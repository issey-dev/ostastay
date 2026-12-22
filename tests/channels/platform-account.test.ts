import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));
process.env.SECRETS_ENCRYPTION_KEY = "test-platform-account-key";

const { prisma } = await import("@/lib/db");
const { createSession } = await import("@/lib/auth");
const { ensureRoles, SYSTEM_ROLE_DEFS } = await import("../../prisma/rbac-seed-data");
const { makeChannelProperty } = await import("../helpers/channel");
const { signStandardWebhook } = await import("../helpers/standard-webhook");
const { pushAvailabilityForLink } = await import("@/lib/channels/push");
const { pollConnection } = await import("@/lib/channels/inbound/poll");
const { BLOCKED_BY_LICENCE } = await import("@/lib/channels/licence");
const accounts = await import("@/app/api/osta/channels/accounts/route");
const hotels = await import("@/app/api/osta/channels/accounts/hotels/route");
const ostaConnections = await import("@/app/api/osta/channels/connections/route");
const ostaConnection = await import("@/app/api/osta/channels/connections/[id]/route");
const ostaWebhook = await import("@/app/api/osta/channels/connections/[id]/webhook/route");
const hubConnections = await import("@/app/api/hub/connections/route");
const hubConnection = await import("@/app/api/hub/connections/[id]/route");
const hubWebhook = await import("@/app/api/hub/connections/[id]/webhook/route");
const hubLink = await import("@/app/api/hub/property-links/[id]/route");
const catalog = await import("@/app/api/hub/property-links/[id]/catalog/route");
const goLive = await import("@/app/api/hub/property-links/[id]/go-live/route");
const signedWebhook = await import("@/app/api/channels/webhook/p/[providerId]/route");

// Uppsolut's own account at a channel manager: who may set it up and use it, and that one
// customer can never reach another customer's hotel through it. ZimmerStack's API is a stand-in.

const P = "ZIMMERSTACK";
const KEY = "zsk_test_uppsolut_company_key";
const SECRET = `whsec_${Buffer.from("platform-account-secret").toString("base64")}`;
type Call = { method: string; path: string; hotel?: string; ahead: boolean };
let calls: Call[] = [];
let hotelIds: { id: number; name: string; currency: string }[] = [];
let live = false;
let ready = true;
/** What POST /go-live does besides switching on. */
let goLiveReply: () => Response | null = () => null;
let nextHotel = 9000;
let ostaUser: string;

const json = (data: unknown, status = 200, message = "") => new Response(JSON.stringify({ statuscode: status, message, data }), { status });
const send = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const id = (value: string) => ({ params: Promise.resolve({ id: value }) });

async function makeUser(enterpriseId: string) {
  const osta = await prisma.enterprise.findFirstOrThrow({ where: { slug: "test-osta" } });
  const roles = await ensureRoles(prisma, osta.id, SYSTEM_ROLE_DEFS, true);
  const user = await prisma.user.create({
    data: {
      enterpriseId, email: `pa-${randomBytes(5).toString("hex")}@test.local`, passwordHash: await bcrypt.hash("password123", 4),
      firstName: "T", lastName: "U", scope: "ENTERPRISE", roles: { create: { roleId: roles["Admin"] } },
    },
  });
  return user.id;
}
async function as(userId: string) {
  cookieJar.clear();
  await createSession(userId);
}
const setAddon = (enterpriseId: string, enabled: boolean) =>
  prisma.enterpriseAddonAccess.upsert({
    where: { enterpriseId_module: { enterpriseId, module: "CHANNEL_ZIMMERSTACK" } },
    create: { enterpriseId, module: "CHANNEL_ZIMMERSTACK", enabled },
    update: { enabled },
  });

async function customer(addon = true) {
  const slug = `pa-${randomBytes(4).toString("hex")}`;
  const { id: enterpriseId } = await prisma.enterprise.create({ data: { name: slug, slug, type: "STANDARD" } });
  await prisma.enterpriseLicense.create({ data: { enterpriseId, tier: "STANDARD", maxProperties: 5 } });
  if (addon) await setAddon(enterpriseId, true);
  return { enterpriseId, userId: await makeUser(enterpriseId), property: await makeChannelProperty(enterpriseId) };
}
function newHotel(currency = "USD") {
  const hotel = { id: nextHotel++, name: "Zimmer Hotel", currency };
  hotelIds.push(hotel);
  return String(hotel.id);
}
const connect = (propertyId: string, externalPropertyId: string) =>
  ostaConnections.POST(send({ provider: P, propertyId, externalPropertyId, name: `ZS ${externalPropertyId}` }));

/** A customer connected and fully mapped, with prices. Leaves the customer signed in. */
async function connected() {
  const c = await customer();
  const hotel = newHotel();
  await as(ostaUser);
  const res = await connect(c.property.id, hotel);
  expect(res.status, await res.clone().text()).toBe(201);
  const connection = await prisma.channelConnection.findUniqueOrThrow({ where: { propertyId: c.property.id } });
  const link = await prisma.channelPropertyLink.findUniqueOrThrow({ where: { propertyId: c.property.id } });
  await as(c.userId);
  const type = await prisma.roomType.create({ data: { propertyId: c.property.id, name: "Deluxe", code: "DLX", baseOccupancy: 2, maxOccupancy: 2 } });
  await prisma.room.create({ data: { propertyId: c.property.id, roomTypeId: type.id, roomNumber: "1", status: "CLEAN" } });
  const plan = await prisma.ratePlan.create({ data: { propertyId: c.property.id, code: "BAR", name: "BAR" } });
  const patch = (body: unknown) => hubLink.PATCH(send(body), id(link.id));
  expect((await patch({ roomTypeId: type.id, externalRoomId: "412" })).status).toBe(200);
  expect((await patch({ ratePlanId: plan.id, roomTypeId: type.id, externalRateId: "901" })).status).toBe(200);
  return { ...c, hotel, connection, link, type, plan, patch };
}

beforeAll(async () => {
  const osta = await prisma.enterprise.upsert({ where: { slug: "test-osta" }, update: {}, create: { name: "Osta", slug: "test-osta", type: "INTERNAL" } });
  ostaUser = await makeUser(osta.id);
});
beforeEach(async () => {
  calls = [];
  live = false;
  ready = true;
  goLiveReply = () => null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const path = url.replace("https://api.zimmerstack.com/api/v1/connect-api/v1", "").split("?")[0];
    calls.push({ method: init.method!, path, hotel: headers["X-ZS-Property"], ahead: headers["X-ZS-Before-Go-Live"] === "true" });
    if (path === "/properties") return json({ keyKind: "company", properties: hotelIds.map((h) => ({ ...h, sandbox: true })) });
    if (path === "/catalog") return json({ currency: "USD", roomTypes: [{ id: 412, name: "Deluxe Room" }], ratePlans: [{ id: 901, roomTypeId: 412, name: "Room only" }] });
    if (path === "/readiness") return json({ live, ready, checks: [{ id: "prices_hold", passed: ready, summary: "Prices", action: ready ? null : "Send them" }] });
    if (path === "/go-live") {
      const reply = goLiveReply();
      if (reply) return reply;
      live = true;
      return json({ live: true });
    }
    if (init.method === "PUT") return json({ batchId: `b${calls.length}`, rejected: [] });
    return json({ items: [], more: false });
  }));
  await as(ostaUser);
  const res = await accounts.PATCH(send({ provider: P, apiKey: KEY }));
  expect(res.status, await res.clone().text()).toBe(200);
});
afterEach(() => cookieJar.clear());

describe("the account itself", () => {
  it("stores the key and the webhook secret encrypted and never returns them", async () => {
    expect((await accounts.PATCH(send({ provider: P, webhookSecret: "not-a-secret" }))).status).toBe(403);
    expect((await accounts.PATCH(send({ provider: P, webhookSecret: SECRET }))).status).toBe(200);
    const text = await (await accounts.GET()).text();
    expect(text).toContain('"hasWebhookSecret":true');
    for (const secret of [KEY, SECRET]) expect(text).not.toContain(secret);
    const row = await prisma.channelProviderAccount.findFirstOrThrow({ where: { provider: P } });
    for (const secret of [KEY, SECRET]) expect(JSON.stringify(row)).not.toContain(secret);
  });

  it("is closed to a customer's admin", async () => {
    await as((await customer()).userId);
    expect((await accounts.GET()).status).toBe(403);
    expect((await accounts.PATCH(send({ provider: P, apiKey: KEY }))).status).toBe(403);
    expect((await hotels.GET(new Request(`http://localhost/x?provider=${P}`))).status).toBe(403);
  });

  it("exists only for a channel manager that runs on one", async () => {
    expect((await accounts.PATCH(send({ provider: "BEDS24", inviteCode: "x" }))).status).toBe(403);
  });

  it("refuses a new key that cannot reach a hotel already connected", async () => {
    const h = await connected();
    await as(ostaUser);
    const before = await prisma.channelProviderAccount.findFirstOrThrow({ where: { provider: P } });
    const all = hotelIds;
    hotelIds = all.filter((x) => String(x.id) !== h.hotel);
    const res = await accounts.PATCH(send({ provider: P, apiKey: "zsk_test_another_company" }));
    hotelIds = all;
    expect(res.status).toBe(403);
    expect((await prisma.channelProviderAccount.findFirstOrThrow({ where: { provider: P } })).credentials).toBe(before.credentials);
  });
});

describe("connecting a hotel", () => {
  it("needs the add-on", async () => {
    const c = await customer(false);
    const res = await connect(c.property.id, newHotel());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(BLOCKED_BY_LICENCE);
  });

  it("cannot be done by the customer, add-on or not", async () => {
    const c = await customer();
    await as(c.userId);
    const res = await hubConnections.POST(send({ provider: P, propertyId: c.property.id, externalPropertyId: newHotel(), name: "Mine", apiKey: "zsk_test_mine" }));
    expect(res.status).toBe(403);
    expect(await prisma.channelConnection.count({ where: { propertyId: c.property.id } })).toBe(0);
  });

  it("takes a hotel of the account once, and only in the property's currency", async () => {
    const h = await connected();
    expect(h.connection).toMatchObject({ managedBy: "OSTA", credentials: null });
    expect(h.connection.accountId).toBeTruthy();
    const other = await customer();
    await as(ostaUser);
    expect((await connect(other.property.id, h.hotel)).status).toBe(403);
    expect((await connect(other.property.id, "123456789")).status).toBe(403);
    expect((await connect(other.property.id, newHotel("EUR"))).status).toBe(403);
    const list = (await (await hotels.GET(new Request(`http://localhost/x?provider=${P}`))).json()).hotels;
    expect(list.find((x: { id: string }) => x.id === h.hotel).connectedTo).toBe("Channel Property");
  });

  it("gives one hotel to one of two properties connected at the same moment", async () => {
    const [a, b] = [await customer(), await customer()];
    await as(ostaUser);
    const hotel = newHotel();
    const statuses = (await Promise.all([connect(a.property.id, hotel), connect(b.property.id, hotel)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([201, 403]);
  });

  it("lets Osta correct the hotel, but not to one already used", async () => {
    const [a, b] = [await connected(), await connected()];
    await as(ostaUser);
    const change = (externalPropertyId: string) => ostaConnection.PATCH(send({ externalPropertyId }), id(b.connection.id));
    expect((await change(a.hotel)).status).toBe(403);
    expect((await change(newHotel())).status).toBe(200);
  });

  it("leaves the customer nothing of the account to change", async () => {
    const [mine, theirs] = [await connected(), await connected()];
    await as(mine.userId);
    const patch = (body: unknown) => hubConnection.PATCH(send(body), id(mine.connection.id));
    expect((await patch({ externalPropertyId: theirs.hotel })).status).toBe(403);
    expect((await patch({ externalPropertyId: newHotel() })).status).toBe(403);
    expect((await patch({ apiKey: "zsk_test_mine", inviteCode: "x" })).status).toBeGreaterThanOrEqual(400);
    expect((await hubWebhook.POST(send({}), id(mine.connection.id))).status).toBe(403);
    expect((await hubConnection.DELETE(send({}), id(mine.connection.id))).status).toBe(403);
    await as(ostaUser);
    expect((await ostaWebhook.POST(send({}), id(mine.connection.id))).status).toBe(403);
    const after = await prisma.channelConnection.findUniqueOrThrow({ where: { id: mine.connection.id }, include: { propertyLinks: true } });
    expect(after).toMatchObject({ credentials: null, webhookTokenHash: null });
    expect(after.propertyLinks[0].externalPropertyId).toBe(mine.hotel);
  });
});

describe("the add-on switched off", () => {
  it("stops pushes and polls, says so in the console, and still stores a booking", async () => {
    const h = await connected();
    await as(ostaUser);
    await accounts.PATCH(send({ provider: P, webhookSecret: SECRET }));
    await prisma.channelPropertyLink.update({ where: { id: h.link.id }, data: { syncEnabled: true } });
    await setAddon(h.enterpriseId, false);
    calls = [];

    expect(await pushAvailabilityForLink({ enterpriseId: h.enterpriseId, linkId: h.link.id })).toMatchObject({ status: "SKIPPED", reason: BLOCKED_BY_LICENCE });
    expect(await pollConnection(h.connection.id)).toMatchObject({ status: "SKIPPED", reason: BLOCKED_BY_LICENCE });
    expect(calls).toEqual([]);
    const { connections } = await (await ostaConnections.GET()).json();
    expect(connections.find((c: { id: string }) => c.id === h.connection.id).blockedByLicence).toBe(true);

    const raw = JSON.stringify({
      id: "evt_1", type: "channel.booking.created", sequence: 1, property: { id: Number(h.hotel) },
      data: { booking: { id: 1, version: 1, status: "CONFIRMED", rooms: [{ roomTypeId: 412, ratePlanId: 901, checkIn: "2027-03-01", checkOut: "2027-03-02" }] } },
    });
    const res = await signedWebhook.POST(new Request("http://localhost/x", { method: "POST", body: raw, headers: signStandardWebhook(raw, SECRET) }), { params: Promise.resolve({ providerId: P }) });
    expect(res.status).toBe(200);
    expect(await prisma.channelInboundBooking.count({ where: { connectionId: h.connection.id } })).toBe(1);

    await setAddon(h.enterpriseId, true);
    expect((await pollConnection(h.connection.id)).reason).not.toBe(BLOCKED_BY_LICENCE);
  });
});

describe("mapping and going live", () => {
  it("offers the hotel's own rooms and rates", async () => {
    const h = await connected();
    const res = await catalog.GET(new Request("http://localhost/x"), id(h.link.id));
    expect((await res.json()).catalog).toMatchObject({ roomTypes: [{ id: "412" }], ratePlans: [{ id: "901", roomTypeId: "412" }] });
    await as((await customer()).userId);
    expect((await catalog.GET(new Request("http://localhost/x"), id(h.link.id))).status).toBeGreaterThanOrEqual(403);
  });

  it("forgets a room type's rates when it is matched to another room", async () => {
    const h = await connected();
    const rates = () => prisma.channelRatePlanMap.count({ where: { linkId: h.link.id } });
    await h.patch({ roomTypeId: h.type.id, externalRoomId: "412", shared: true });
    expect(await rates()).toBe(1);
    await h.patch({ roomTypeId: h.type.id, externalRoomId: "413" });
    expect(await rates()).toBe(0);
  });

  it("sends prices ahead, goes live, then sends the room counts", async () => {
    const h = await connected();
    const step = (action: string) => goLive.POST(send({ action }), id(h.link.id));
    expect((await h.patch({ syncEnabled: true })).status).toBe(403);

    // Without a single price there is nothing to send, and saying "sent" would mislead.
    expect((await step("SEND_PRICES")).status).toBe(403);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    const tomorrow = new Date();
    tomorrow.setHours(0, 0, 0, 0);
    tomorrow.setDate(tomorrow.getDate() + 1);
    await prisma.priceCalendar.create({ data: { ratePlanId: h.plan.id, roomTypeId: h.type.id, date: tomorrow, price: 100 } });

    expect((await step("SEND_PRICES")).status).toBe(200);
    expect(calls.some((c) => c.path === "/rates")).toBe(true);
    const ahead = calls.filter((c) => c.method === "PUT");
    expect(ahead.length).toBeGreaterThan(0);
    expect(ahead.every((c) => c.ahead && c.path !== "/availability" && c.hotel === h.hotel)).toBe(true);

    calls = [];
    const res = await step("GO_LIVE");
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await res.json()).push.status).toBe("SENT");
    const order = calls.map((c) => `${c.method} ${c.path}`);
    expect(order.indexOf("POST /go-live")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("PUT /availability")).toBeGreaterThan(order.indexOf("POST /go-live"));
    expect(calls.some((c) => c.ahead)).toBe(false);
    expect((await prisma.channelPropertyLink.findUniqueOrThrow({ where: { id: h.link.id } })).syncEnabled).toBe(true);
    expect((await step("SEND_PRICES")).status).toBe(403);
  });

  it("does not share when ZimmerStack says the hotel is not ready", async () => {
    const h = await connected();
    ready = false;
    goLiveReply = () => json({ code: "NOT_READY" }, 409, "Not ready");
    const res = await goLive.POST(send({ action: "GO_LIVE" }), id(h.link.id));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await prisma.channelPropertyLink.findUniqueOrThrow({ where: { id: h.link.id } })).syncEnabled).toBe(false);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("carries on when the hotel went live but the answer was lost", async () => {
    const h = await connected();
    goLiveReply = () => {
      live = true;
      throw new Error("socket hang up");
    };
    const res = await goLive.POST(send({ action: "GO_LIVE" }), id(h.link.id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(calls.some((c) => c.path === "/availability")).toBe(true);
  });
});
