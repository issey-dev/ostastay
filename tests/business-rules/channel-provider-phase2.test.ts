import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { randomBytes } from "crypto";
import type { ChannelProvider, ProviderContext, PushCheck, PushOutcome } from "@/lib/channels/provider";

process.env.SECRETS_ENCRYPTION_KEY = "test-channel-provider-phase2-key";

// A vendor unlike Beds24: a fixed API key, pushes confirmed later, a rate per room type. It
// proves the engine follows declared capabilities (CHANNEL_PROVIDERS_PLAN.md, Phase 2).
const fake = vi.hoisted(() => ({
  outcome: { state: "CONFIRMED" } as unknown,
  check: { state: "PENDING" } as unknown,
  contexts: [] as unknown[],
}));

vi.mock("@/lib/channels/providers/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/channels/providers/registry")>();
  const base = actual.getProvider("BEDS24");
  const keyVendor: ChannelProvider = {
    ...base,
    id: "KEYCM",
    displayName: "KeyCM",
    capabilities: { ...base.capabilities, auth: "API_KEY", pushConfirmation: "DEFERRED", rateMapping: "PER_PLAN_AND_ROOM_TYPE" },
    connect: async (input) => ({ apiKey: input.apiKey }),
    authorize: async (creds) => ({ auth: creds.apiKey }),
    checkCredentials: async (creds) => ({ auth: creds.apiKey }),
    credentialHealth: () => null,
    isValidRateId: (v) => v.length > 0,
    push: async (_payload, ctx) => {
      fake.contexts.push(ctx);
      return fake.outcome as PushOutcome;
    },
    checkPush: async () => {
      if (fake.check instanceof Error) throw fake.check;
      return fake.check as PushCheck;
    },
  };
  return {
    ...actual,
    getProvider: (id: string) => (id === "KEYCM" ? keyVendor : actual.getProvider(id)),
    isConnectableProvider: (id: string) => id === "KEYCM" || actual.isConnectableProvider(id),
  };
});

const { prisma } = await import("@/lib/db");
const { decryptSecret, encryptSecret, isEncryptedSecret } = await import("@/lib/secret-crypto");
const { encryptCredentials, readCredentials, HAS_CREDENTIALS_WHERE } = await import("@/lib/channels/core/credentials");
const { connectProperty, makeChannelProperty, channelTarget } = await import("../helpers/channel");
const { createConnection, getProviderContext, reauthorizeConnection, testConnection } = await import("@/lib/channels/connection");
const { pushAvailabilityForLink } = await import("@/lib/channels/push");
const { checkPendingPushes, prunePushBatches } = await import("@/lib/channels/push-batches");
const { setRatePlanMapping, listPropertyLinks } = await import("@/lib/channels/sharing");
const { resolveRatesForLink } = await import("@/lib/channels/rates");
const { ingestBooking } = await import("@/lib/channels/inbound/ingest");
const { convertInboundBooking } = await import("@/lib/channels/inbound/convert");
const { setBookingDefaults } = await import("@/lib/channels/defaults");
const { findJob } = await import("@/lib/jobs");

const HOUR = 3_600_000;
const day = (offset: number) => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset);
};
const load = (id: string) => prisma.channelConnection.findUniqueOrThrow({ where: { id }, include: { account: true } });

let enterpriseId: string;
beforeAll(async () => {
  const slug = `prov2-${randomBytes(4).toString("hex")}`;
  enterpriseId = (await prisma.enterprise.create({ data: { name: "Provider Phase 2", slug } })).id;
  await prisma.enterpriseLicense.create({ data: { enterpriseId, tier: "STANDARD", maxProperties: 50 } });
});
beforeEach(() => {
  fake.outcome = { state: "CONFIRMED" };
  fake.check = { state: "PENDING" };
  fake.contexts = [];
});
afterEach(() => vi.unstubAllGlobals());

const beds24Answers = (token: string) => ({ ok: true, status: 200, json: async () => ({ token, expiresIn: 86400 }) }) as unknown as Response;

/** A connected property with one mapped room type. */
async function sellable(connection: Record<string, unknown> = {}) {
  const property = await makeChannelProperty(enterpriseId);
  const made = await connectProperty(property.id, { syncEnabled: true, connection });
  const roomTypes = [];
  for (const [i, code] of ["STD", "DLX"].entries()) {
    const rt = await prisma.roomType.create({ data: { propertyId: property.id, name: code, code, maxOccupancy: 2 } });
    await prisma.room.create({ data: { propertyId: property.id, roomTypeId: rt.id, roomNumber: `${i + 1}01`, status: "AVAILABLE" } });
    await prisma.channelRoomTypeMap.create({ data: { linkId: made.link.id, roomTypeId: rt.id, externalRoomId: `${i + 1}` } });
    roomTypes.push(rt);
  }
  return { property, roomTypes, ...made };
}
const keyCm = () => ({ provider: "KEYCM", refreshToken: null, credentials: encryptCredentials({ apiKey: "key-1" }) });

describe("credentials", () => {
  it("a connection made before this release keeps working and moves over when its token is renewed", async () => {
    const property = await makeChannelProperty(enterpriseId);
    const { connection } = await connectProperty(property.id, {
      connection: {
        refreshToken: encryptSecret("old-refresh"),
        accessToken: encryptSecret("still-good"),
        accessTokenExpiresAt: new Date(Date.now() + 6 * HOUR),
      },
    });
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) => beds24Answers("renewed"));
    vi.stubGlobal("fetch", fetchSpy);

    // The cached token is used as it is: no call, nothing rewritten.
    expect((await getProviderContext(connection.id)).auth).toBe("still-good");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await load(connection.id)).credentials).toBeNull();

    await prisma.channelConnection.update({ where: { id: connection.id }, data: { accessTokenExpiresAt: new Date(Date.now() - HOUR) } });
    expect((await getProviderContext(connection.id)).auth).toBe("renewed");
    expect(fetchSpy.mock.calls[0][1].headers).toMatchObject({ refreshToken: "old-refresh" });

    const row = await load(connection.id);
    expect(isEncryptedSecret(row.credentials)).toBe(true);
    expect(readCredentials(row)).toMatchObject({ refreshToken: "old-refresh", accessToken: "renewed" });
    // The older columns stay in step, so the previous version could take over again.
    expect(decryptSecret(row.refreshToken)).toBe("old-refresh");
    expect(decryptSecret(row.accessToken)).toBe("renewed");
    expect(row.lastTokenRefreshAt).not.toBeNull();
  });

  it.each(["renewal", "failed renewal"])("a %s that overlaps a re-authorize never undoes it", async (kind) => {
    const property = await makeChannelProperty(enterpriseId);
    const { connection } = await connectProperty(property.id, { connection: { refreshToken: encryptSecret("old-refresh") } });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/authentication/setup")) {
        return { ok: true, status: 200, json: async () => ({ refreshToken: "new-refresh", token: "new-access", expiresIn: 86400 }) } as unknown as Response;
      }
      // The operator re-authorizes while the renewal is waiting for its answer.
      await reauthorizeConnection(connection.id, { inviteCode: "fresh" });
      return kind === "renewal" ? beds24Answers("from-old") : ({ ok: false, status: 401, json: async () => ({ error: "dead" }) } as unknown as Response);
    }));

    await getProviderContext(connection.id).catch(() => null);
    const row = await load(connection.id);
    expect(readCredentials(row)).toMatchObject({ refreshToken: "new-refresh", accessToken: "new-access" });
    expect(row).toMatchObject({ status: "CONNECTED", lastError: null });
  });

  it("an API-key vendor connects, is found by the jobs, and never asks for a keep-alive", async () => {
    const created = await createConnection({ ...(await channelTarget(enterpriseId)), provider: "KEYCM", name: "Key", setup: { apiKey: "secret-key" } });
    expect(created).toMatchObject({ hasCredentials: true, needsKeepAlive: false, daysUntilRefreshTokenExpiry: null, refreshTokenIdleDays: null });
    expect(JSON.stringify(created)).not.toContain("secret-key");

    const row = await load(created.id);
    expect(row.credentials).not.toContain("secret-key");
    expect(row.refreshToken).toBeNull();
    expect(await prisma.channelConnection.count({ where: { id: created.id, ...HAS_CREDENTIALS_WHERE } })).toBe(1);
    expect((await testConnection(created.id)).status).toBe("CONNECTED");
  });

  it("a connection on a platform account uses the account's key and cannot be re-authorized alone", async () => {
    const account = await prisma.channelProviderAccount.create({
      data: { provider: "KEYCM", name: `Partner ${randomBytes(3).toString("hex")}`, credentials: encryptCredentials({ apiKey: "partner-key" }) },
    });
    const { connection, link } = await sellable({ provider: "KEYCM", refreshToken: null, accountId: account.id });

    expect(await pushAvailabilityForLink({ enterpriseId, linkId: link.id, days: 2 })).toMatchObject({ status: "PUSHED" });
    expect(fake.contexts[0] as ProviderContext).toMatchObject({ auth: "partner-key", externalPropertyId: link.externalPropertyId });
    await expect(reauthorizeConnection(connection.id, { apiKey: "x" })).rejects.toThrow(/platform account/);
    await expect(prisma.channelProviderAccount.delete({ where: { id: account.id } })).rejects.toThrow();
  });
});

describe("push outcomes", () => {
  const batchesOf = (connectionId: string) => prisma.channelPushBatch.findMany({ where: { connectionId }, orderBy: { sentAt: "asc" } });

  it("leaves no record when confirmed on the spot", async () => {
    const { connection, link } = await sellable(keyCm());
    expect((await pushAvailabilityForLink({ enterpriseId, linkId: link.id, days: 2 })).status).toBe("PUSHED");
    expect(await batchesOf(connection.id)).toEqual([]);
  });

  it("is not reported as done until the vendor confirms it", async () => {
    const { connection, link } = await sellable(keyCm());
    fake.outcome = { state: "PENDING", ref: "batch-9" };
    expect(await pushAvailabilityForLink({ enterpriseId, linkId: link.id, days: 2 })).toMatchObject({ status: "SENT", reason: "Waiting for KeyCM to confirm" });
    expect(await batchesOf(connection.id)).toMatchObject([{ state: "PENDING", providerRef: "batch-9" }]);

    // Being unable to ask says nothing about the push: it stays pending.
    fake.check = new Error("offline");
    await checkPendingPushes(enterpriseId);
    expect(await batchesOf(connection.id)).toMatchObject([{ state: "PENDING" }]);

    fake.check = { state: "LANDED" };
    expect((await findJob("channel-push-check")!.run(enterpriseId)).summary).toMatch(/1 confirmed/);
    expect(await batchesOf(connection.id)).toMatchObject([{ state: "LANDED", refusedSummary: null }]);
  });

  it("records refused values, at once or found later", async () => {
    const { connection, link } = await sellable(keyCm());
    fake.outcome = { state: "PARTIAL", refused: "2 nights over the price limit" };
    const now = await pushAvailabilityForLink({ enterpriseId, linkId: link.id, days: 2 });
    expect(now.status).toBe("PARTIAL");
    expect(now.reason).toContain("2 nights over the price limit");

    fake.outcome = { state: "PENDING", ref: "b" };
    await pushAvailabilityForLink({ enterpriseId, linkId: link.id, days: 2 });
    fake.check = { state: "PARTIAL", refused: "1 night" };
    await checkPendingPushes(enterpriseId);
    expect(await batchesOf(connection.id)).toMatchObject([
      { state: "PARTIAL", refusedSummary: "2 nights over the price limit" },
      { state: "PARTIAL", refusedSummary: "1 night" },
    ]);
  });

  it("gives up on a push never confirmed within a day, and prunes only finished ones", async () => {
    const { connection } = await sellable(keyCm());
    const old = new Date(Date.now() - 200 * 24 * HOUR);
    await prisma.channelPushBatch.createMany({
      data: [
        { connectionId: connection.id, state: "PENDING", providerRef: "lost", sentAt: new Date(Date.now() - 25 * HOUR) },
        { connectionId: connection.id, state: "PENDING", providerRef: "recent" },
        { connectionId: connection.id, state: "LANDED", sentAt: old },
      ],
    });
    await prunePushBatches(enterpriseId, 90);
    await checkPendingPushes(enterpriseId);
    expect(await batchesOf(connection.id)).toMatchObject([
      { providerRef: "lost", state: "FAILED", refusedSummary: "KeyCM never confirmed this push" },
      { providerRef: "recent", state: "PENDING" },
    ]);
  });
});

describe("rates per room type", () => {
  it("prices each room type under its own external rate", async () => {
    const { property, roomTypes: [std, dlx], link } = await sellable(keyCm());
    const plan = await prisma.ratePlan.create({ data: { propertyId: property.id, code: "BAR", name: "BAR" } });
    for (const [rt, price] of [[std, 100], [dlx, 150]] as const) {
      await prisma.priceCalendar.create({ data: { ratePlanId: plan.id, roomTypeId: rt.id, date: day(1), price } });
    }
    const map = (roomTypeId: string | undefined, externalRateId: string) =>
      setRatePlanMapping({ enterpriseId, linkId: link.id, ratePlanId: plan.id, roomTypeId, externalRateId });

    await expect(map(undefined, "r")).rejects.toThrow(/which room type/);
    const elsewhere = await sellable(keyCm());
    await expect(map(elsewhere.roomTypes[0].id, "r")).rejects.toThrow(/does not belong/);

    await map(std.id, "r-old");
    await map(std.id, "r-std");
    await map(dlx.id, "r-dlx");
    const rates = await resolveRatesForLink({ propertyId: property.id, linkId: link.id, roomTypeIds: [std.id, dlx.id], from: day(1), to: day(2) });
    const seen = (id: string) => rates.get(id)!.map((r) => [r.externalRateId, Object.values(r.prices)]);
    expect(seen(std.id)).toEqual([["r-std", [100]]]);
    expect(seen(dlx.id)).toEqual([["r-dlx", [150]]]);

    await map(std.id, "");
    expect(await prisma.channelRatePlanMap.findMany({ where: { ratePlanId: plan.id } })).toMatchObject([{ roomTypeId: dlx.id }]);
  });

  it("a one-rate-per-plan vendor still has at most one, in the code and in the database", async () => {
    const { property, roomTypes: [std], link } = await sellable();
    const plan = await prisma.ratePlan.create({ data: { propertyId: property.id, code: "BAR", name: "BAR" } });
    const map = (externalRateId: string, roomTypeId?: string) =>
      setRatePlanMapping({ enterpriseId, linkId: link.id, ratePlanId: plan.id, roomTypeId, externalRateId });

    await expect(map("1", std.id)).rejects.toThrow(/not mapped per room type/);
    await map("1");
    await map("2");
    expect((await listPropertyLinks(enterpriseId, property.id))[0].ratePlans[0].externalRateId).toBe("2");
    await expect(
      prisma.channelRatePlanMap.create({ data: { linkId: link.id, ratePlanId: plan.id, externalRateId: "3" } })
    ).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("inbound bookings", () => {
  const parsed = (over: Record<string, unknown>) => ({
    externalBookingId: "B1", externalRoomId: "1", channelName: "Direct", channelStatus: "confirmed",
    guestFirstName: "A", guestLastName: "B", guestEmail: null, arrival: day(3), departure: day(5),
    adults: 2, children: 0, totalAmount: 100, currency: "USD", problem: null, ...over,
  });
  const receive = (connectionId: string, over: Record<string, unknown>) =>
    ingestBooking({ enterpriseId, connectionId, raw: {}, source: "WEBHOOK", parse: () => parsed(over), isCancelled: (s) => s === "cancelled" });

  it("ignores an older revision that arrives late", async () => {
    const { connection } = await sellable(keyCm());
    await receive(connection.id, { version: 2, channelStatus: "cancelled" });
    expect(await receive(connection.id, { version: 1 })).toMatchObject({ status: "STALE", inventoryChanged: false });
    const row = () => prisma.channelInboundBooking.findFirstOrThrow({ where: { connectionId: connection.id } });
    expect(await row()).toMatchObject({ channelStatus: "cancelled", externalVersion: 2 });

    expect((await receive(connection.id, { version: 2, channelStatus: "cancelled" })).status).toBe("UPDATED");
    expect((await receive(connection.id, { version: 3 })).status).toBe("UPDATED");
    expect(await row()).toMatchObject({ channelStatus: "confirmed", externalVersion: 3, kind: "OTA" });
  });

  it("books on the mapped rate plan the vendor named, else on the default", async () => {
    const { property, roomTypes: [std], connection, link } = await sellable(keyCm());
    const [fallback, named] = await Promise.all(
      ["DEF", "NRF"].map((code) => prisma.ratePlan.create({ data: { propertyId: property.id, code, name: code } }))
    );
    await setBookingDefaults({ enterpriseId, linkId: link.id, ratePlanId: fallback.id, mealPlanCode: "NONE" });
    await setRatePlanMapping({ enterpriseId, linkId: link.id, ratePlanId: named.id, roomTypeId: std.id, externalRateId: "ext-nrf" });

    const planFor = async (id: string, externalRatePlanId: string | null, from: number) => {
      await receive(connection.id, { externalBookingId: id, externalRatePlanId, kind: "DIRECT", arrival: day(from), departure: day(from + 1) });
      const row = await prisma.channelInboundBooking.findFirstOrThrow({ where: { connectionId: connection.id, externalBookingId: id } });
      expect(row.kind).toBe("DIRECT");
      const done = await convertInboundBooking(row.id);
      expect(done).toMatchObject({ status: "CONVERTED" });
      return (await prisma.roomAssignment.findFirstOrThrow({ where: { reservationId: done.reservationId } })).ratePlanId;
    };
    expect(await planFor("N1", "ext-nrf", 10)).toBe(named.id);
    expect(await planFor("N2", "not-mapped", 12)).toBe(fallback.id);
    expect(await planFor("N3", null, 14)).toBe(fallback.id);
  });
});
