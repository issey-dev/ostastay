import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { readdirSync } from "fs";
import path from "path";

// Uppsolut runs every channel connection from the Osta console; a hotel only learns whether it
// is connected (DECISIONS.md, 2026-12-22).

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));

const { prisma } = await import("@/lib/db");
const { createSession } = await import("@/lib/auth");
const { ensureRoles, SYSTEM_ROLE_DEFS } = await import("../../prisma/rbac-seed-data");
const { connectProperty, makeChannelProperty } = await import("../helpers/channel");
const { connectedPropertyIds } = await import("@/lib/channels/status");
const { pollConnection } = await import("@/lib/channels/inbound/poll");
const { getOstaNavCounts } = await import("@/lib/osta/attention");
const { findJob } = await import("@/lib/jobs");
const connections = await import("@/app/api/osta/channels/connections/route");

const ROOT = path.resolve(__dirname, "../../src/app/api/osta/channels");
const routes = (readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => f.replaceAll("\\", "/"));

let enterpriseId: string;
let hotelAdmin: string;
let ostaAdmin: string;

beforeAll(async () => {
  const osta = await prisma.enterprise.upsert({ where: { slug: "test-osta" }, update: {}, create: { name: "Osta", slug: "test-osta", type: "INTERNAL" } });
  const roles = await ensureRoles(prisma, osta.id, SYSTEM_ROLE_DEFS, true);
  const slug = `oo-${randomBytes(4).toString("hex")}`;
  enterpriseId = (await prisma.enterprise.create({ data: { name: slug, slug, type: "STANDARD" } })).id;
  await prisma.enterpriseLicense.create({ data: { enterpriseId, tier: "STANDARD", maxProperties: 20 } });
  const passwordHash = await bcrypt.hash("password123", 4);
  const user = async (of: string) =>
    (await prisma.user.create({
      data: { enterpriseId: of, email: `oo-${randomBytes(5).toString("hex")}@test.local`, passwordHash, firstName: "T", lastName: "U", scope: "ENTERPRISE", roles: { create: { roleId: roles["Admin"] } } },
    })).id;
  hotelAdmin = await user(enterpriseId);
  ostaAdmin = await user(osta.id);
});
beforeEach(() => cookieJar.clear());
afterEach(() => vi.unstubAllGlobals());

const connect = async (connection: Record<string, unknown> = {}, syncEnabled = true) => {
  const property = await makeChannelProperty(enterpriseId);
  return { property, ...(await connectProperty(property.id, { syncEnabled, connection: { status: "CONNECTED", ...connection } })) };
};

describe("the channel routes", () => {
  it.each(routes)("%s is closed to a hotel's admin, even for their own hotel", async (file) => {
    const { connection, link } = await connect();
    await createSession(hotelAdmin);
    const route = (await import(/* @vite-ignore */ path.join(ROOT, file))) as Record<string, (r: Request, c: unknown) => Promise<Response>>;
    const id = file.startsWith("links/") ? link.id : connection.id;
    const methods = ["GET", "POST", "PATCH", "DELETE"].filter((m) => route[m]);
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) {
      const request = new Request(`http://localhost/x?connectionId=${connection.id}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
      expect((await route[method](request, { params: Promise.resolve({ id }) })).status, `${method} ${file}`).toBe(403);
    }
    expect(await prisma.channelConnection.count({ where: { id: connection.id } })).toBe(1);
  });

  it("are gone from the hotel's own side", () => {
    const hub = readdirSync(path.resolve(ROOT, "../../hub"));
    expect(hub.filter((d) => ["connections", "property-links", "inbound-bookings", "sync-logs"].includes(d))).toEqual([]);
  });
});

describe("what a hotel is told", () => {
  it("connected only when rooms and prices really go out", async () => {
    const working = await connect();
    const failing = await connect({ status: "ERROR" });
    const notSharing = await connect({}, false);
    const removed = await connect({ provider: "BEDS24" });
    const addonOff = await connect({ provider: "ZIMMERSTACK" });
    const ids = [working, failing, notSharing, removed, addonOff].map((c) => c.property.id);
    expect([...(await connectedPropertyIds(ids))]).toEqual([working.property.id]);

    await prisma.enterpriseAddonAccess.create({ data: { enterpriseId, module: "CHANNEL_ZIMMERSTACK", enabled: true } });
    expect((await connectedPropertyIds(ids)).has(addonOff.property.id)).toBe(true);
  });
});

describe("a hotel still on Beds24", () => {
  it("is flagged to Osta, exchanges nothing and can be disconnected", async () => {
    const before = (await getOstaNavCounts()).failingChannels;
    const { connection } = await connect({ provider: "BEDS24" });
    expect((await getOstaNavCounts()).failingChannels).toBe(before + 1);
    expect((await pollConnection(connection.id)).status).toBe("SKIPPED");
    await createSession(ostaAdmin);
    const { connections: list } = await (await connections.GET()).json();
    expect(list.find((c: { id: string }) => c.id === connection.id)).toMatchObject({ retired: true, provider: "BEDS24" });
    const { DELETE } = await import("@/app/api/osta/channels/connections/[id]/route");
    expect((await DELETE(new Request("http://localhost/x"), { params: Promise.resolve({ id: connection.id }) })).status).toBe(200);
  });
});

describe("a connection that stops working", () => {
  const answer = (status: number, body: unknown = { error: "no" }) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
  const fresh = { accessToken: "token", accessTokenExpiresAt: new Date(Date.now() + 3_600_000 * 5) };
  const load = (id: string) => prisma.channelConnection.findUniqueOrThrow({ where: { id } });
  const HOUR = 3_600_000;

  it("counts as failing at once when its key is refused, and is announced once", async () => {
    const { connection } = await connect({ ...fresh, lastHealthCheckAt: new Date() });
    answer(401);
    expect((await pollConnection(connection.id)).newlyFailing?.error).toBeTruthy();
    expect((await load(connection.id)).status).toBe("ERROR");
    expect((await pollConnection(connection.id)).newlyFailing).toBeUndefined();
  });

  it("counts as failing after an hour when it cannot be reached, and recovers by itself", async () => {
    const { connection } = await connect({ ...fresh, lastHealthCheckAt: new Date() });
    answer(503);
    expect(await pollConnection(connection.id)).toMatchObject({ status: "FAILED", newlyFailing: undefined });
    expect((await load(connection.id)).status).toBe("CONNECTED");

    await prisma.channelConnection.update({ where: { id: connection.id }, data: { lastHealthCheckAt: new Date(Date.now() - 2 * HOUR) } });
    expect((await pollConnection(connection.id)).newlyFailing).toBeTruthy();
    expect(await load(connection.id)).toMatchObject({ status: "ERROR", lastError: expect.any(String) });

    answer(200, { data: [] });
    expect((await pollConnection(connection.id)).status).toBe("POLLED");
    expect(await load(connection.id)).toMatchObject({ status: "CONNECTED", lastError: null });
  });

  it("does not stop the scheduled booking check for the other hotels", async () => {
    answer(401);
    await expect(findJob("channel-booking-poll")!.run(enterpriseId)).resolves.toBeTruthy();
  });
});
