import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomBytes } from "crypto";

process.env.SECRETS_ENCRYPTION_KEY = "test-zimmerstack-key";

const { prisma } = await import("@/lib/db");
const { encryptSecret } = await import("@/lib/secret-crypto");
const { encryptCredentials } = await import("@/lib/channels/core/credentials");
const { connectProperty, makeChannelProperty } = await import("../helpers/channel");
const { signStandardWebhook } = await import("../helpers/standard-webhook");
const { getProvider } = await import("@/lib/channels/providers/registry");
const { pushAvailabilityForLink } = await import("@/lib/channels/push");
const { checkPendingPushes } = await import("@/lib/channels/push-batches");
const { pollConnection } = await import("@/lib/channels/inbound/poll");
const { convertInboundBooking } = await import("@/lib/channels/inbound/convert");
const { setRatePlanMapping } = await import("@/lib/channels/sharing");
const { POST } = await import("@/app/api/channels/webhook/p/[providerId]/route");

// The real ZimmerStack provider against a stand-in for their API, built from their reference.

const SECRET = `whsec_${Buffer.from("zimmerstack-test-secret").toString("base64")}`;
const day = (offset: number) => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset);
};
const iso = (offset: number) => {
  const d = day(offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type Update = { roomTypeId?: number; ratePlanId?: number; dateFrom: string; dateTo: string; available?: number; stopSell?: boolean; rate?: string; currency?: string };
type SentCall = { method: string; path: string; headers: Record<string, string>; updates: Update[]; dryRun?: boolean };
type Reply = { status?: number; code?: string; message?: string; data?: Record<string, unknown>; retryAfter?: string } | "down";
type Answer = Reply | undefined | Promise<Reply | undefined>;
let calls: SentCall[] = [];
/** In the order they took effect, which is not always the order they were sent. */
let applied: SentCall[] = [];
let answer: (c: SentCall) => Answer = () => undefined;
let enterpriseId: string;
let nextId = 4000;

beforeAll(async () => {
  const slug = `zs-${randomBytes(4).toString("hex")}`;
  enterpriseId = (await prisma.enterprise.create({ data: { name: "Zimmer", slug } })).id;
  await prisma.enterpriseLicense.create({ data: { enterpriseId, tier: "STANDARD", maxProperties: 50 } });
  await prisma.enterpriseAddonAccess.create({ data: { enterpriseId, module: "CHANNEL_ZIMMERSTACK", enabled: true } });
});
beforeEach(() => {
  calls = [];
  applied = [];
  answer = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.zimmerstack.com/api/v1/connect-api/v1", "");
    const c: SentCall = { method: init.method!, path, headers: init.headers as Record<string, string>, updates: init.body ? JSON.parse(init.body as string).updates : [], dryRun: !!init.body && JSON.parse(init.body as string).dryRun === true };
    calls.push(c);
    const a = (await answer(c)) ?? {};
    if (a === "down") throw new Error("connect ECONNREFUSED");
    const status = a.status ?? 200;
    if (status < 400) applied.push(c);
    const data = a.data ?? (status >= 400 ? { code: a.code } : c.method === "PUT" ? { batchId: `b${calls.length}`, rejected: [] } : { items: [], more: false });
    return new Response(JSON.stringify({ statuscode: status, message: a.message ?? "", data }), {
      status,
      headers: { RateLimit: '"key";r=117;t=42, "property";r=296;t=42', "RateLimit-Policy": '"key";q=120;w=60', ...(a.retryAfter ? { "Retry-After": a.retryAfter } : {}) },
    });
  }));
});
// Never unstubbed: a webhook also pushes in the background, which can outlive its test and must
// not reach the real ZimmerStack.

/** Two room types with two rooms each, one plan at 100 and 200, matched to ZimmerStack ids. */
async function hotel(opts: { syncEnabled?: boolean } = {}) {
  const property = await makeChannelProperty(enterpriseId);
  const zsId = String(nextId++);
  const { connection, link } = await connectProperty(property.id, {
    syncEnabled: opts.syncEnabled ?? true,
    externalPropertyId: zsId,
    connection: { provider: "ZIMMERSTACK", refreshToken: null, credentials: encryptCredentials({ apiKey: "zsk_test_key" }), webhookSecret: encryptSecret(SECRET) },
  });
  const plan = await prisma.ratePlan.create({ data: { propertyId: property.id, code: "BAR", name: "BAR" } });
  const types = [];
  for (const [code, room, rate, price] of [["DLX", "412", "901", 100], ["STE", "413", "902", 200]] as const) {
    const type = await prisma.roomType.create({ data: { propertyId: property.id, name: code, code, baseOccupancy: 2, maxOccupancy: 3 } });
    for (const n of [1, 2]) await prisma.room.create({ data: { propertyId: property.id, roomTypeId: type.id, roomNumber: `${code}${n}`, status: "CLEAN" } });
    await prisma.channelRoomTypeMap.create({ data: { linkId: link.id, roomTypeId: type.id, externalRoomId: room } });
    for (const d of [1, 2]) await prisma.priceCalendar.create({ data: { ratePlanId: plan.id, roomTypeId: type.id, date: day(d), price } });
    await setRatePlanMapping({ enterpriseId, linkId: link.id, ratePlanId: plan.id, roomTypeId: type.id, externalRateId: rate });
    types.push(type);
  }
  return { property, connection, link, plan, types, zsId };
}
type Hotel = Awaited<ReturnType<typeof hotel>>;

const push = (h: Hotel) => pushAvailabilityForLink({ enterpriseId, linkId: h.link.id, from: iso(1), days: 3 });
const puts = (path: string) => calls.filter((c) => c.method === "PUT" && c.path === path);
/** Rooms on sale on day 1, by ZimmerStack room type, in the latest push. */
const onSale = () => Object.fromEntries(applied.filter((c) => c.path === "/availability").at(-1)!.updates.filter((u) => u.dateFrom <= iso(1) && iso(1) <= u.dateTo).map((u) => [u.roomTypeId, u.available]));

const room = (roomTypeId: number, over = {}) => ({ roomTypeId, ratePlanId: roomTypeId === 412 ? 901 : 902, adults: 2, children: 0, checkIn: iso(1), checkOut: iso(2), amount: 100, status: "UPCOMING", ...over });
const booking = (rooms: unknown[], over: Record<string, unknown> = {}) => ({
  id: 7001, version: 1, status: "CONFIRMED", channel: { otaName: "BookingCom", sourceGroup: "INDIRECT" }, stay: { checkIn: iso(1), checkOut: iso(2) },
  guest: { fullName: "Asha Verma", firstName: "Asha", lastName: "Verma", email: null }, occupancy: { adults: 2, children: 0 },
  amounts: { currency: "USD", total: 300 }, rooms, ...over,
});
async function webhook(h: Hotel, b: unknown, over: Record<string, unknown> = {}) {
  const raw = JSON.stringify({ id: "evt_1", type: "channel.booking.created", sequence: 1, property: { id: Number(h.zsId) }, data: { booking: b }, ...over });
  const res = await POST(new Request("http://localhost/x", { method: "POST", body: raw, headers: signStandardWebhook(raw, SECRET) }), { params: Promise.resolve({ providerId: "ZIMMERSTACK" }) });
  expect(res.status).toBe(200);
}
const stored = (h: Hotel) => prisma.channelInboundBooking.findMany({ where: { connectionId: h.connection.id }, orderBy: { externalBookingId: "asc" } });

describe("sending to ZimmerStack", () => {
  it("sends room counts, closings, prices and openings in that order, and closes nights without a price", async () => {
    const h = await hotel();
    await prisma.availabilityRestriction.create({ data: { propertyId: h.property.id, roomTypeId: h.types[0].id, date: day(2) } });
    expect(await push(h)).toMatchObject({ status: "SENT" });

    expect(calls.map((c) => c.path)).toEqual(["/availability", "/restrictions", "/rates", "/restrictions"]);
    for (const c of calls) expect(c.headers).toMatchObject({ Authorization: "Bearer zsk_test_key", "X-ZS-Property": h.zsId });
    expect(new Set(calls.map((c) => c.headers["x-idempotency-key"])).size).toBe(4);
    expect(calls[0].updates).toEqual([
      { roomTypeId: 412, dateFrom: iso(1), dateTo: iso(1), available: 2 },
      { roomTypeId: 412, dateFrom: iso(2), dateTo: iso(2), available: 0 },
      { roomTypeId: 412, dateFrom: iso(3), dateTo: iso(3), available: 2 },
      { roomTypeId: 413, dateFrom: iso(1), dateTo: iso(3), available: 2 },
    ]);
    // Day 2 has a stop sale on the first room type; day 3 has no price on either.
    expect(calls[1].updates).toEqual([
      { ratePlanId: 901, dateFrom: iso(2), dateTo: iso(3), stopSell: true },
      { ratePlanId: 902, dateFrom: iso(3), dateTo: iso(3), stopSell: true },
    ]);
    expect(calls[3].updates).toEqual([
      { ratePlanId: 901, dateFrom: iso(1), dateTo: iso(1), stopSell: false },
      { ratePlanId: 902, dateFrom: iso(1), dateTo: iso(2), stopSell: false },
    ]);
    expect(calls[2].updates).toEqual([
      { ratePlanId: 901, dateFrom: iso(1), dateTo: iso(2), rate: "100.00", currency: "USD" },
      { ratePlanId: 902, dateFrom: iso(1), dateTo: iso(2), rate: "200.00", currency: "USD" },
    ]);
    expect(await prisma.channelConnection.findUniqueOrThrow({ where: { id: h.connection.id } })).toMatchObject({ rateLimitTotal: 120, rateLimitRemaining: 117 });
  });

  it("opens a night once it has a price, but not when the price is refused", async () => {
    const h = await hotel();
    for (const t of h.types) await prisma.priceCalendar.create({ data: { ratePlanId: h.plan.id, roomTypeId: t.id, date: day(3), price: 150 } });
    answer = (c) => (c.path === "/rates" && c.updates.some((u) => u.ratePlanId === 902) ? { status: 422, code: "RATE_OUT_OF_BAND", message: "rate plan 902: below the band" } : undefined);
    expect(await push(h)).toMatchObject({ status: "SENT" });
    // Closed, not merely left alone: it may be open there from before, at an old price.
    expect(puts("/restrictions").flatMap((c) => c.updates)).toEqual([
      { ratePlanId: 902, dateFrom: iso(1), dateTo: iso(2), stopSell: true },
      { ratePlanId: 902, dateFrom: iso(3), dateTo: iso(3), stopSell: true },
      { ratePlanId: 901, dateFrom: iso(1), dateTo: iso(3), stopSell: false },
    ]);
    expect(applied.at(-1)!.path).toBe("/restrictions");

    // A push that fails on the prices has closed what must close, and opened nothing.
    calls = [];
    await prisma.priceCalendar.deleteMany({ where: { ratePlanId: h.plan.id, date: day(3) } });
    answer = (c) => (c.path === "/rates" ? { status: 429, code: "RATE_LIMITED", retryAfter: "900" } : undefined);
    expect(await push(h)).toMatchObject({ status: "FAILED" });
    expect(puts("/restrictions").flatMap((c) => c.updates.map((u) => [u.ratePlanId, u.dateFrom, u.stopSell]))).toEqual([[901, iso(3), true], [902, iso(3), true]]);
  });

  it("closes only the night whose price is refused", async () => {
    const h = await hotel();
    await prisma.priceCalendar.updateMany({ where: { ratePlanId: h.plan.id, roomTypeId: h.types[1].id, date: day(2) }, data: { price: 5 } });
    answer = (c) => (c.path === "/rates" && c.updates.some((u) => u.rate === "5.00") ? { status: 422, code: "RATE_OUT_OF_BAND", message: "902 is below the band" } : undefined);
    expect(await push(h)).toMatchObject({ status: "SENT" });
    const landed = applied.filter((c) => c.path === "/restrictions").flatMap((c) => c.updates).filter((u) => u.ratePlanId === 902);
    expect(landed.filter((u) => !u.stopSell)).toEqual([{ ratePlanId: 902, dateFrom: iso(1), dateTo: iso(1), stopSell: false }]);
    expect(landed.filter((u) => u.stopSell).map((u) => u.dateFrom).sort()).toEqual([iso(2), iso(3)]);
    expect(applied.filter((c) => c.path === "/rates").flatMap((c) => c.updates.map((u) => u.rate)).sort()).toEqual(["100.00", "200.00"]);
  });

  it("gives up looking for the bad nights after a while, and closes all that are in doubt", async () => {
    const h = await hotel();
    await prisma.priceCalendar.deleteMany({ where: { ratePlanId: h.plan.id } });
    await prisma.priceCalendar.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ ratePlanId: h.plan.id, roomTypeId: h.types[0].id, date: day(i + 1), price: 1 + i })) });
    answer = (c) => (c.path === "/rates" ? { status: 422, code: "RATE_OUT_OF_BAND", message: "below the band" } : undefined);
    await pushAvailabilityForLink({ enterpriseId, linkId: h.link.id, from: iso(1), days: 100 });
    expect(puts("/rates").length).toBeLessThan(45);
    const own = puts("/restrictions").flatMap((c) => c.updates).filter((u) => u.ratePlanId === 901);
    expect(own.every((u) => u.stopSell)).toBe(true);
    const closed = new Set(own.flatMap((u) => Array.from({ length: 100 }, (_, i) => iso(i + 1)).filter((d) => u.dateFrom <= d && d <= u.dateTo)));
    expect(closed.size).toBe(100);
  });

  it("closes a night whose price a channel refused earlier", async () => {
    const h = await hotel();
    answer = (c) => {
      if (c.path !== "/rates") return undefined;
      return { data: c.dryRun ? { held: [{ ratePlanIds: [901], dateFrom: iso(2), dateTo: iso(2), reason: "too low" }] } : { batchId: "r", rejected: [{ cells: 1, error: "held: too low" }] } };
    };
    await push(h);
    const own = puts("/restrictions").flatMap((c) => c.updates).filter((u) => u.ratePlanId === 901);
    expect(own).toEqual([
      { ratePlanId: 901, dateFrom: iso(3), dateTo: iso(3), stopSell: true },
      { ratePlanId: 901, dateFrom: iso(2), dateTo: iso(2), stopSell: true },
      { ratePlanId: 901, dateFrom: iso(1), dateTo: iso(1), stopSell: false },
    ]);
  });

  it("counts as landed only when every write has, and reports what was refused later", async () => {
    const h = await hotel();
    const state = async () => (await prisma.channelPushBatch.findFirstOrThrow({ where: { connectionId: h.connection.id } }));
    await push(h);
    answer = (c) => ({ data: { status: c.path === "/batches/b3" ? "pending" : "landed" } });
    await checkPendingPushes(enterpriseId);
    expect((await state()).state).toBe("PENDING");
    answer = (c) => ({ data: c.path === "/batches/b3" ? { status: "failed", pendingCells: 2, parkedCells: 2, lastError: "from the price before" } : { status: "landed" } });
    await checkPendingPushes(enterpriseId);
    expect((await state()).state).toBe("PENDING");
    answer = (c) => ({ data: c.path === "/batches/b3" ? { status: "failed", pendingCells: 0, parkedCells: 1, lastError: "Rate too low for this plan" } : { status: "landed" } });
    await checkPendingPushes(enterpriseId);
    expect(await state()).toMatchObject({ state: "PARTIAL", refusedSummary: "Rate too low for this plan" });
    // Seen in the exchange log too, once, on this property.
    expect(await prisma.channelSyncLog.findMany({ where: { connectionId: h.connection.id, operation: "ari.push.refused" } })).toMatchObject([
      { ok: false, propertyId: h.property.id, errorMessage: "Rate too low for this plan" },
    ]);
  });

  it("one bad room or price does not hold back the others", async () => {
    const h = await hotel();
    answer = (c) => {
      if (c.path === "/availability" && c.updates.some((u) => u.roomTypeId === 412)) return { status: 400, code: "UNKNOWN_ROOM_TYPE", message: "room type(s) 412 do not belong to this property" };
      if (c.path === "/rates" && c.updates.some((u) => u.ratePlanId === 902)) return { status: 422, code: "RATE_OUT_OF_BAND", message: "rate plan 902: 200 USD is below the band" };
    };
    expect(await push(h)).toMatchObject({ status: "SENT" });
    expect(puts("/availability").at(-1)!.updates.map((u) => u.roomTypeId)).toEqual([413]);
    expect(puts("/rates").some((c) => c.updates.every((u) => u.ratePlanId === 901))).toBe(true);

    answer = () => ({ data: { status: "landed" } });
    await checkPendingPushes(enterpriseId);
    const { state, refusedSummary } = await prisma.channelPushBatch.findFirstOrThrow({ where: { connectionId: h.connection.id } });
    expect(state).toBe("PARTIAL");
    expect(refusedSummary).toContain("412");
    expect(refusedSummary).toContain("902");
  });

  it("waits out a throttle and an outage with the same idempotency key, and gives up on a long one", async () => {
    const h = await hotel();
    answer = () => (calls.length === 1 ? { status: 429, code: "RATE_LIMITED", retryAfter: "0" } : calls.length === 2 ? "down" : undefined);
    expect((await push(h)).status).toBe("SENT");
    const tries = puts("/availability");
    expect(tries).toHaveLength(3);
    expect(new Set(tries.map((c) => c.headers["x-idempotency-key"])).size).toBe(1);

    calls = [];
    answer = () => ({ status: 503, code: "WRITES_FROZEN", retryAfter: "900" });
    expect(await push(h)).toMatchObject({ status: "FAILED", reason: "ZimmerStack has paused all updates for now" });
    expect(calls).toHaveLength(1);
  });

  it("a push held up by ZimmerStack cannot put a room sold meanwhile back on sale", async () => {
    const h = await hotel();
    let release = () => {};
    const held = new Promise<undefined>((r) => (release = () => r(undefined)));
    answer = () => (calls.length === 1 ? held : undefined);
    const first = push(h);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await prisma.channelInboundBooking.create({
      data: { enterpriseId, connectionId: h.connection.id, externalBookingId: "x", source: "POLL", rawPayload: "{}", propertyId: h.property.id, roomTypeId: h.types[0].id, arrival: day(1), departure: day(2), channelStatus: "CONFIRMED" },
    });
    const later = [push(h), push(h), push(h)];
    await new Promise((r) => setTimeout(r, 2000));
    release();
    await Promise.all([first, ...later]);
    // Rooms left on day 1, in the order each push took effect. Once down to 1 it must never go
    // back up, and the three that waited are one push.
    const left = applied.filter((c) => c.path === "/availability").map((c) => c.updates[0].available);
    expect(left).toEqual([2, 1]);
  });

  it("says plainly when the hotel is not live or the key is refused", async () => {
    const h = await hotel();
    answer = () => ({ status: 409, code: "ARI_NOT_AUTHORITATIVE", message: "…" });
    expect(await push(h)).toMatchObject({ status: "FAILED", reason: "This hotel is not live in ZimmerStack yet, so nothing was sent" });
    answer = () => ({ status: 401, code: "API_KEY_REVOKED", message: "Unauthorized" });
    expect(await push(h)).toMatchObject({ status: "FAILED", reason: "Authentication failed: This ZimmerStack API key was revoked" });
  });

  it("keeps each request inside their limits", async () => {
    const nights = Array.from({ length: 365 }, (_, i) => ({ date: iso(i), available: i % 2, closed: false, prices: {} }));
    const type = (id: number) => ({ roomTypeId: `${id}`, roomTypeName: "T", roomTypeCode: "T", externalRoomId: `${id}`, rateIds: [], nights });
    const { payload } = getProvider("ZIMMERSTACK").buildAvailabilityPayload({
      linkId: "l", propertyId: "p", propertyName: "P", externalPropertyId: "1", syncEnabled: true, currency: "USD", unpricedNights: "CLOSED", from: iso(0), to: iso(365), excluded: [],
      roomTypes: Array.from({ length: 20 }, (_, i) => type(500 + i)),
    });
    await getProvider("ZIMMERSTACK").push(payload, { connectionId: "c", externalPropertyId: "1", auth: "k" });
    expect(Math.max(...calls.map((c) => c.updates.length))).toBeLessThanOrEqual(1000);
    expect(calls.reduce((n, c) => n + c.updates.length, 0)).toBe(7300);
  });
});

describe("receiving from ZimmerStack", () => {
  it("a website booking arriving between two pushes is not sold again", async () => {
    const h = await hotel();
    await push(h);
    expect(onSale()).toEqual({ 412: 2, 413: 2 });
    await webhook(h, booking([room(412)], { channel: { otaName: "Website", sourceGroup: "DIRECT" } }), { type: "direct.booking.created" });
    expect(await stored(h)).toMatchObject([{ externalBookingId: "7001", kind: "DIRECT", totalAmount: 300, roomTypeId: h.types[0].id }]);
    await push(h);
    expect(onSale()).toEqual({ 412: 1, 413: 2 });
  });

  it("holds every room of a booking, and frees one that a change drops", async () => {
    const h = await hotel();
    await webhook(h, booking([room(413, { amount: 200 }), room(412), room(412)]));
    expect((await stored(h)).map((b) => [b.externalBookingId, b.externalRoomId, b.totalAmount])).toEqual([["7001", "412", 100], ["7001#2", "412", 100], ["7001#3", "413", 200]]);
    await push(h);
    expect(onSale()).toEqual({ 412: 0, 413: 1 });

    await webhook(h, booking([room(412), room(412)], { version: 2 }), { type: "channel.booking.modified" });
    await push(h);
    expect(onSale()).toEqual({ 412: 0, 413: 2 });

    // The first version, delivered again late, changes nothing.
    await webhook(h, booking([room(413), room(412), room(412)]));
    expect((await stored(h)).map((b) => b.channelStatus)).toEqual(["CONFIRMED", "CONFIRMED", "CANCELLED"]);

    await webhook(h, booking([], { version: 3, status: "CANCELLED" }), { type: "channel.booking.cancelled" });
    expect((await stored(h)).map((b) => b.channelStatus)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"]);
    await push(h);
    expect(onSale()).toEqual({ 412: 2, 413: 2 });
  });

  it("ignores a dropped room whose older version arrives only afterwards", async () => {
    const h = await hotel();
    await webhook(h, booking([room(412)], { version: 2 }));
    await webhook(h, booking([room(412), room(413)], { version: 1 }));
    expect((await stored(h)).map((b) => b.externalBookingId)).toEqual(["7001"]);
  });

  it("makes one reservation per room, and cancels the one that is dropped", async () => {
    const h = await hotel();
    await prisma.channelBookingDefaults.create({ data: { linkId: h.link.id, ratePlanId: h.plan.id } });
    await webhook(h, booking([room(412), room(413)]));
    for (const b of await stored(h)) expect(await convertInboundBooking(b.id)).toMatchObject({ status: "CONVERTED" });
    await webhook(h, booking([room(412)], { version: 2 }), { type: "channel.booking.modified" });
    const reservations = await prisma.reservation.findMany({ where: { propertyId: h.property.id }, include: { assignments: true } });
    expect(Object.fromEntries(reservations.map((r) => [r.assignments[0].roomTypeId, r.status]))).toEqual({ [h.types[0].id]: "RESERVED", [h.types[1].id]: "CANCELLED" });
  });

  it("does not call a booking an overbooking because of its own reservations", async () => {
    const h = await hotel();
    await prisma.channelBookingDefaults.create({ data: { linkId: h.link.id, ratePlanId: h.plan.id } });
    const flags = async () => (await stored(h)).map((b) => b.isOverbooking);
    // Both rooms of the type.
    await webhook(h, booking([room(412), room(412)]));
    for (const b of await stored(h)) await convertInboundBooking(b.id);
    await webhook(h, booking([room(412), room(412)]));
    expect(await flags()).toEqual([false, false]);
    await webhook(h, booking([room(412)], { version: 2 }), { type: "channel.booking.modified" });
    expect(await flags()).toEqual([false, false]);
    // A real one is still flagged.
    await webhook(h, booking([room(412), room(412)], { id: 7002 }));
    for (const b of await stored(h)) if (b.status !== "CONVERTED") await convertInboundBooking(b.id);
    await webhook(h, booking([room(412), room(412)], { id: 7002, version: 2 }));
    expect((await stored(h)).filter((b) => b.externalBookingId.startsWith("7002")).some((b) => b.isOverbooking)).toBe(true);
  });

  it("ignores the portal's test event and events that are not bookings, and flags day use", async () => {
    const h = await hotel({ syncEnabled: false });
    await webhook(h, booking([room(412)]), { sequence: undefined });
    await webhook(h, undefined, { type: "channel.sync.alert", data: { sync: { event: "rate_error" } } });
    await webhook(h, booking([room(412)]), { type: "api.booking.modified" });
    expect(await stored(h)).toEqual([]);
    await webhook(h, booking([room(412, { checkOut: iso(1) })]));
    expect((await stored(h))[0].problem).toContain("Day-use");
  });

  it("the backup check reads both lists to the last page", async () => {
    const h = await hotel({ syncEnabled: false });
    answer = (c) => {
      if (c.path.startsWith("/direct-bookings")) return { data: { items: [booking([room(413)], { id: 3 })], more: false } };
      return c.path.includes("cursor=next") ? { data: { items: [booking([room(412)], { id: 2 })], more: false, nextCursor: "z" } } : { data: { items: [booking([room(412)], { id: 1 })], more: true, nextCursor: "next" } };
    };
    expect(await pollConnection(h.connection.id)).toMatchObject({ status: "POLLED", received: 3, created: 3 });
    expect((await stored(h)).map((b) => b.externalBookingId)).toEqual(["1", "2", "3"]);

    answer = (c) => (c.path.startsWith("/direct-bookings") ? { status: 403, code: "SCOPE_MISSING", message: "This API key does not have the direct-bookings:read scope." } : undefined);
    const failed = await pollConnection(h.connection.id);
    expect(failed.status).toBe("FAILED");
    expect(failed.reason).toContain("direct-bookings:read");
  });
});
