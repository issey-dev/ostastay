import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { randomBytes } from "crypto";
import { FAKE_PULL, FAKE_PUSH, makeFakeProvider, signFake, type FakeCell } from "./fake-provider";

process.env.SECRETS_ENCRYPTION_KEY = "test-fake-provider-engine-key";

// The awkward fake vendor, run through the real engine and routes end to end.
vi.mock("@/lib/channels/providers/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/channels/providers/registry")>();
  const fakes = [makeFakeProvider("FAKEPUSH"), makeFakeProvider("FAKEPULL")];
  return { ...actual, getProvider: (id: string) => fakes.find((f) => f.id === id) ?? actual.getProvider(id) };
});

const { prisma } = await import("@/lib/db");
const { encryptSecret } = await import("@/lib/secret-crypto");
const { encryptCredentials } = await import("@/lib/channels/core/credentials");
const { connectProperty, makeChannelProperty } = await import("../helpers/channel");
const { pushAvailabilityForLink } = await import("@/lib/channels/push");
const { checkPendingPushes } = await import("@/lib/channels/push-batches");
const { pollConnection } = await import("@/lib/channels/inbound/poll");
const { computeChannelAvailability } = await import("@/lib/channels/sync");
const { setRatePlanMapping } = await import("@/lib/channels/sharing");
const signedWebhook = await import("@/app/api/channels/webhook/p/[providerId]/route");
const ariRoute = await import("@/app/api/channels/ari/p/[providerId]/route");

const day = (offset: number) => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset);
};
const iso = (offset: number) => {
  const d = day(offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

let enterpriseId: string;
let calls: { method: string; path: string; auth: string; body: unknown }[] = [];
let vendor: (path: string) => unknown = () => ({});

beforeAll(async () => {
  const slug = `fake-${randomBytes(4).toString("hex")}`;
  enterpriseId = (await prisma.enterprise.create({ data: { name: "Fake Vendor", slug } })).id;
  await prisma.enterpriseLicense.create({ data: { enterpriseId, tier: "STANDARD", maxProperties: 50 } });
});
beforeEach(() => {
  calls = [];
  vendor = (path) => (path.endsWith("/ari") ? { batch: "b-1" } : {});
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace("https://fake-cm.test", "");
    calls.push({ method: init.method!, path, auth: (init.headers as Record<string, string>).Authorization, body: init.body ? JSON.parse(init.body as string) : null });
    const body = vendor(path);
    return { ok: !(body instanceof Error), status: body instanceof Error ? 500 : 200, json: async () => (body instanceof Error ? { error: body.message } : body) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

/** One room type (base 2, max 3), three rooms, $100 + $30 per extra adult on day 1. */
async function hotel(provider: string, opts: { secret?: string; accountId?: string; externalPropertyId?: string; syncEnabled?: boolean } = {}) {
  const property = await makeChannelProperty(enterpriseId);
  const { connection, link } = await connectProperty(property.id, {
    syncEnabled: opts.syncEnabled ?? true,
    externalPropertyId: opts.externalPropertyId,
    connection: {
      provider, refreshToken: null,
      ...(opts.accountId ? { accountId: opts.accountId } : { credentials: encryptCredentials({ apiKey: "hotel-key" }), webhookSecret: encryptSecret(opts.secret ?? "hook-secret") }),
    },
  });
  const roomType = await prisma.roomType.create({ data: { propertyId: property.id, name: "Deluxe", code: "DLX", baseOccupancy: 2, maxOccupancy: 3 } });
  const rooms = [];
  for (const roomNumber of ["101", "102", "103"]) {
    rooms.push(await prisma.room.create({ data: { propertyId: property.id, roomTypeId: roomType.id, roomNumber, status: "CLEAN" } }));
  }
  await prisma.channelRoomTypeMap.create({ data: { linkId: link.id, roomTypeId: roomType.id, externalRoomId: "deluxe" } });
  const plan = await prisma.ratePlan.create({ data: { propertyId: property.id, code: "BAR", name: "BAR" } });
  await prisma.priceCalendar.create({ data: { ratePlanId: plan.id, roomTypeId: roomType.id, date: day(1), price: 100, extraAdultPrice: 30 } });
  await setRatePlanMapping({ enterpriseId, linkId: link.id, ratePlanId: plan.id, roomTypeId: roomType.id, externalRateId: "r-bar" });
  return { property, connection, link, roomType, rooms, plan };
}
type Hotel = Awaited<ReturnType<typeof hotel>>;

async function stay(h: Hotel, from: number, to: number, roomId: string | null, status = "RESERVED") {
  const guest = await prisma.profile.create({ data: { enterpriseId, profileType: "GUEST", firstName: "T", lastName: "G" } });
  const reservation = await prisma.reservation.create({
    data: {
      propertyId: h.property.id, primaryGuestId: guest.upid, checkInDate: day(from), checkOutDate: day(to), status,
      confirmationNo: `F-${randomBytes(5).toString("hex")}`,
    },
  });
  await prisma.roomAssignment.create({
    data: { reservationId: reservation.id, roomId, roomTypeId: h.roomType.id, ratePlanId: h.plan.id, startDate: day(from), endDate: day(to) },
  });
}

const booking = (over: Record<string, unknown> = {}) => ({
  ref: "F-1", rev: 1, room: "deluxe", rate: "r-bar", via: "ota", state: "ok", from: iso(1), to: iso(2), adults: 2, kids: 0, total: 100, cur: "USD",
  guest: { first: "A", last: "B" }, ...over,
});
const post = (route: { POST: typeof signedWebhook.POST } | { POST: typeof ariRoute.POST }, providerId: string, body: unknown, secret: string, at?: number) => {
  const raw = JSON.stringify(body);
  return route.POST(new Request("http://localhost/x", { method: "POST", body: raw, headers: signFake(raw, secret, at) }), { params: Promise.resolve({ providerId }) });
};
const stored = (connectionId: string) => prisma.channelInboundBooking.findMany({ where: { connectionId } });

describe("pushing to it", () => {
  it("sends a price per guest count, matching what the PMS charges, and confirms later", async () => {
    const h = await hotel(FAKE_PUSH);
    expect((await pushAvailabilityForLink({ enterpriseId, linkId: h.link.id, from: iso(1), days: 2 })).status).toBe("SENT");
    expect(calls[0]).toMatchObject({ path: `/properties/${h.link.externalPropertyId}/ari`, auth: "Bearer hotel-key" });
    expect(calls[0].body).toEqual([
      { room: "deluxe", date: iso(1), left: 3, closed: false, rates: { "r-bar": { 1: 100, 2: 100, 3: 130 } } },
      { room: "deluxe", date: iso(2), left: 3, closed: false, rates: {} },
    ]);

    vendor = () => ({ state: "partly", why: "1 price refused" });
    await checkPendingPushes(enterpriseId);
    expect(await prisma.channelPushBatch.findMany({ where: { connectionId: h.connection.id } })).toMatchObject([
      { providerRef: "b-1", state: "PARTIAL", refusedSummary: "1 price refused" },
    ]);
  });

  it("a vendor with one price per night gets no per-guest or per-room detail", async () => {
    const h = await hotel(FAKE_PUSH);
    await prisma.channelConnection.update({ where: { id: h.connection.id }, data: { provider: "TOKENCM" } });
    const [type] = (await computeChannelAvailability({ enterpriseId, linkId: h.link.id, from: day(1), to: day(2) })).roomTypes;
    expect(type).not.toHaveProperty("units");
    expect(type.nights[0]).toEqual({ date: iso(1), available: 3, closed: false, prices: { "r-bar": 100 } });
  });
});

describe("receiving from it", () => {
  it("stores a signed booking, then confirms it", async () => {
    const h = await hotel(FAKE_PUSH, { syncEnabled: false });
    const body = { property: h.link.externalPropertyId, reservations: [booking({ payment: { card: { number: "4111111111111111" } } })] };
    let storedBeforeAck = 0;
    const inner = vendor;
    vendor = (path) => {
      if (path.endsWith("/ack")) storedBeforeAck = calls.length;
      return inner(path);
    };
    expect((await post(signedWebhook, FAKE_PUSH, body, "hook-secret")).status).toBe(200);
    expect(storedBeforeAck).toBeGreaterThan(0);
    expect(await stored(h.connection.id)).toMatchObject([{ externalBookingId: "F-1", roomTypeId: h.roomType.id, cardSupplied: true }]);
    expect(calls).toMatchObject([{ path: "/bookings/F-1/ack", auth: "Bearer hotel-key", body: { rev: 1 } }]);
    // Logged against its property, which is how the Hub's Logs screen finds it.
    expect(await prisma.channelSyncLog.count({ where: { propertyId: h.property.id, operation: "booking.webhook" } })).toBe(1);
  });

  it("refuses a wrong secret, a tampered body, a replay and an unknown vendor, all alike", async () => {
    const h = await hotel(FAKE_PUSH);
    const body = { property: h.link.externalPropertyId, reservations: [booking()] };
    const raw = JSON.stringify(body);
    const responses = [
      await post(signedWebhook, FAKE_PUSH, body, "wrong"),
      await signedWebhook.POST(
        new Request("http://localhost/x", { method: "POST", body: raw.replace("F-1", "F-2"), headers: signFake(raw, "hook-secret") }),
        { params: Promise.resolve({ providerId: FAKE_PUSH }) }
      ),
      await post(signedWebhook, FAKE_PUSH, body, "hook-secret", Date.now() - 3_600_000),
      await post(signedWebhook, "NOPE", body, "hook-secret"),
      await post(signedWebhook, "TOKENCM", body, "hook-secret"),
      await post(signedWebhook, FAKE_PUSH, { ...body, property: "nobody" }, "hook-secret"),
    ];
    for (const r of responses) expect([r.status, await r.json()]).toEqual([404, { error: "Not found" }]);
    expect(await stored(h.connection.id)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("one account key serves many hotels, each booking reaching its own; a doubtful one reaches none", async () => {
    const account = await prisma.channelProviderAccount.create({
      data: { provider: FAKE_PUSH, name: `Acc ${randomBytes(3).toString("hex")}`, credentials: encryptCredentials({ apiKey: "partner-key" }), webhookSecret: encryptSecret("partner-hook") },
    });
    const id = `P-${randomBytes(3).toString("hex")}`;
    const a = await hotel(FAKE_PUSH, { accountId: account.id, externalPropertyId: `${id}-a`, syncEnabled: false });
    const b = await hotel(FAKE_PUSH, { accountId: account.id, externalPropertyId: `${id}-b`, syncEnabled: false });
    const send = (property: string) => post(signedWebhook, FAKE_PUSH, { property, reservations: [booking()] }, "partner-hook");

    expect((await send(`${id}-b`)).status).toBe(200);
    expect([(await stored(a.connection.id)).length, (await stored(b.connection.id)).length]).toEqual([0, 1]);
    expect(calls[0].auth).toBe("Bearer partner-key");

    // Someone typed the same id for a second hotel: refused rather than guessed.
    const c = await hotel(FAKE_PUSH, { accountId: account.id, externalPropertyId: `${id}-a`, syncEnabled: false });
    expect((await send(`${id}-a`)).status).toBe(404);
    expect([(await stored(a.connection.id)).length, (await stored(c.connection.id)).length]).toEqual([0, 0]);

    // The same id at a hotel with its own secret is no obstacle, and cannot be used to intercept.
    const own = await hotel(FAKE_PUSH, { secret: "own-hook", externalPropertyId: `${id}-b`, syncEnabled: false });
    expect((await send(`${id}-b`)).status).toBe(200);
    expect(await stored(own.connection.id)).toEqual([]);
  });

  it("polls, confirms what it stored and not what it could not, and survives a failed confirmation", async () => {
    const h = await hotel(FAKE_PUSH);
    vendor = (path) =>
      path.startsWith("/bookings?") ? { reservations: [booking({ ref: "A" }), booking({ ref: null }), booking({ ref: "B" })] }
      : path === "/bookings/A/ack" ? new Error("try later") : {};
    expect(await pollConnection(h.connection.id)).toMatchObject({ status: "POLLED", received: 3, created: 2 });
    expect(calls.filter((c) => c.path.endsWith("/ack")).map((c) => c.path)).toEqual(["/bookings/A/ack", "/bookings/B/ack"]);

    // Re-sent because the first confirmation failed: nothing doubles, and it is confirmed again.
    vendor = (path) => (path.startsWith("/bookings?") ? { reservations: [booking({ ref: "A" })] } : {});
    expect(await pollConnection(h.connection.id)).toMatchObject({ created: 0, updated: 1, inventoryChanged: 0 });
    expect(calls.at(-1)!.path).toBe("/bookings/A/ack");
    expect(await stored(h.connection.id)).toHaveLength(2);
  });
});

describe("being read by it", () => {
  const read = async (h: Hotel, over: Record<string, unknown> = {}, secret = "hook-secret", providerId = FAKE_PULL) => {
    const res = await post(ariRoute, providerId, { property: h.link.externalPropertyId, from: iso(1), to: iso(3), ...over }, secret);
    return { status: res.status, body: (await res.json()) as { cells: FakeCell[] } };
  };

  it("lists each room, never more open than are really left", async () => {
    const h = await hotel(FAKE_PULL);
    await stay(h, 1, 2, h.rooms[0].id); // 101 taken on day 1
    await stay(h, 1, 2, null); // a booking with no room yet takes one more, whichever it is
    await stay(h, 0, 1, h.rooms[1].id); // left that morning: free again on day 1
    await stay(h, 1, 3, h.rooms[1].id, "CANCELLED");

    const { status, body } = await read(h);
    expect(status).toBe(200);
    const open = (offset: number) => body.cells.filter((c) => c.date === iso(offset) && c.left > 0).map((c) => c.unit);
    expect(open(1)).toEqual(["102"]);
    expect(open(2)).toEqual(["101", "102", "103"]);
    expect(body.cells[0].rates).toEqual({ "r-bar": { 1: 100, 2: 100, 3: 130 } });
    expect(await prisma.channelSyncLog.count({ where: { connectionId: h.connection.id, operation: "ari.read" } })).toBe(1);
  });

  it("closes every room on a stop-sale, and never offers one that is out of order", async () => {
    const h = await hotel(FAKE_PULL);
    await prisma.room.update({ where: { id: h.rooms[0].id }, data: { status: "OUT_OF_ORDER" } });
    await prisma.availabilityRestriction.create({ data: { propertyId: h.property.id, roomTypeId: null, date: day(1) } });
    const { body } = await read(h);
    expect(body.cells.filter((c) => c.date === iso(1)).map((c) => [c.left, c.closed])).toEqual([[0, true], [0, true], [0, true]]);
    expect(body.cells.filter((c) => c.date === iso(2)).map((c) => c.left)).toEqual([0, 1, 1]);
  });

  it("answers only a signed request, for a vendor that reads, from a hotel that shares", async () => {
    const h = await hotel(FAKE_PULL);
    expect((await read(h, {}, "wrong")).status).toBe(404);
    expect((await read(h, {}, "hook-secret", FAKE_PUSH)).status).toBe(404);
    expect((await read(h, {}, "hook-secret", "TOKENCM")).status).toBe(404);
    expect((await read(h, { to: iso(1) })).status).toBe(400);

    await prisma.channelPropertyLink.update({ where: { id: h.link.id }, data: { syncEnabled: false } });
    expect((await read(h)).status).toBe(403);
    await prisma.channelPropertyLink.update({ where: { id: h.link.id }, data: { syncEnabled: true } });
    await prisma.channelRoomTypeMap.deleteMany({ where: { linkId: h.link.id } });
    expect((await read(h)).status).toBe(409);
  });

  it("is never pushed to", async () => {
    const h = await hotel(FAKE_PULL);
    expect(await pushAvailabilityForLink({ enterpriseId, linkId: h.link.id })).toMatchObject({ status: "SKIPPED", reason: "Fake Pull reads availability from here itself" });
    expect(calls).toEqual([]);
  });
});
