import { describe, it, expect, vi, beforeAll } from "vitest";
import bcrypt from "bcryptjs";

// The Hub Overview (Hub Setup Phase 6 — src/lib/hub-overview.ts): banners only for what
// needs attention, each linking to the fix, scoped to the properties and modules the user
// may set up; channel-manager status per property; failed background jobs only.

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => { cookieJar.set(name, value); },
    delete: (name: string) => { cookieJar.delete(name); },
  }),
}));

const { prisma } = await import("@/lib/db");
const { createSession, destroySession } = await import("@/lib/auth");
const { requireSession } = await import("@/lib/scope");
const { SYSTEM_ROLE_DEFS, ensureRoles } = await import("../../prisma/rbac-seed-data");
const { loadHubOverview } = await import("@/lib/hub-overview");
const { connectProperty } = await import("../helpers/channel");

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function overviewFor(userId: string) {
  cookieJar.clear();
  await createSession(userId);
  try {
    return await loadHubOverview(await requireSession(), "veyo");
  } finally {
    await destroySession();
  }
}

describe("Hub Overview", () => {
  let enterpriseId: string;
  let beachId: string;
  let lagoonId: string;
  let adminId: string;
  let lagoonAdminId: string;

  beforeAll(async () => {
    const osta = await prisma.enterprise.upsert({ where: { slug: "test-osta" }, update: {}, create: { name: "Osta", slug: "test-osta", type: "INTERNAL" } });
    const roleIds = await ensureRoles(prisma, osta.id, SYSTEM_ROLE_DEFS, true);
    enterpriseId = (await prisma.enterprise.create({ data: { name: "OV", slug: `test-ov-${uniq()}`, type: "STANDARD" } })).id;
    const make = (name: string) =>
      prisma.property.create({
        data: { enterpriseId, name, code: `OV-${uniq()}`, legalName: `${name} LLC`, defaultCurrency: "USD", timeZone: "UTC", checkInTime: "14:00", checkOutTime: "11:00" },
      });
    beachId = (await make("Beach")).id;
    lagoonId = (await make("Lagoon")).id;
    const passwordHash = await bcrypt.hash("password123", 10);
    adminId = (await prisma.user.create({
      data: { enterpriseId, email: `ov-admin-${uniq()}@test.local`, passwordHash, firstName: "A", lastName: "A", roles: { create: { roleId: roleIds["Admin"] } }, scope: "ENTERPRISE" },
    })).id;
    lagoonAdminId = (await prisma.user.create({
      data: { enterpriseId, email: `ov-lagoon-${uniq()}@test.local`, passwordHash, firstName: "L", lastName: "A", roles: { create: { roleId: roleIds["Admin"] } }, scope: "PROPERTY", propertyId: lagoonId },
    })).id;
  });

  it("flags missing setup on a bare property, each banner linking to the section that fixes it", async () => {
    const { banners } = await overviewFor(adminId);
    const beach = banners.filter((b) => b.id.startsWith(`${beachId}:`));
    const ids = beach.map((b) => b.id.split(":")[1]);
    expect(ids).toEqual(expect.arrayContaining(["room-types", "accommodation-code", "payment-methods"]));
    const roomTypes = beach.find((b) => b.id.endsWith(":room-types"))!;
    expect(roomTypes.severity).toBe("critical");
    expect(roomTypes.href).toBe(`/e/veyo/hub/p/${beachId}/inventory`);
    // Critical banners come first.
    const firstWarning = banners.findIndex((b) => b.severity === "warning");
    if (firstWarning >= 0) expect(banners.slice(firstWarning).every((b) => b.severity === "warning")).toBe(true);
  });

  it("clears a banner once the setup exists", async () => {
    const rt = await prisma.roomType.create({ data: { propertyId: beachId, code: "STD", name: "Standard", maxOccupancy: 2 } });
    await prisma.room.create({ data: { propertyId: beachId, roomTypeId: rt.id, roomNumber: "101", status: "AVAILABLE" } });
    const { banners } = await overviewFor(adminId);
    expect(banners.some((b) => b.id === `${beachId}:room-types` || b.id === `${beachId}:rooms`)).toBe(false);
  });

  it("tells the hotel only whether its channel manager is connected", async () => {
    const { connection } = await connectProperty(beachId, { syncEnabled: true, connection: { status: "CONNECTED" } });
    const beach = (o: Awaited<ReturnType<typeof overviewFor>>) => o.channels?.find((c) => c.propertyId === beachId);
    let overview = await overviewFor(adminId);
    expect(beach(overview)?.connected).toBe(true);
    expect(overview.channels?.find((c) => c.propertyId === lagoonId)?.connected).toBe(false);

    // What went wrong is Uppsolut's to see and fix: no reason, no banner.
    await prisma.channelConnection.update({ where: { id: connection.id }, data: { status: "ERROR", lastError: "Key was revoked" } });
    overview = await overviewFor(adminId);
    expect(beach(overview)?.connected).toBe(false);
    expect(JSON.stringify(overview)).not.toContain("Key was revoked");
    expect(overview.banners.some((b) => b.id.includes(":channel-"))).toBe(false);
  });

  it("names an overbooked stay still to come until it is acknowledged", async () => {
    const { id: connectionId } = await prisma.channelConnection.findUniqueOrThrow({ where: { propertyId: beachId } });
    const day = (n: number) => new Date(Date.now() + n * 86_400_000);
    const book = (externalBookingId: string, arrival: Date, departure: Date) =>
      prisma.channelInboundBooking.create({
        data: { enterpriseId, propertyId: beachId, connectionId, externalBookingId, source: "POLL", rawPayload: "{}", isOverbooking: true, arrival, departure },
      });
    await book("OTA-PAST", day(-9), day(-7));
    const coming = await book("OTA-COMING", day(5), day(7));
    const banner = async () => (await overviewFor(adminId)).banners.find((b) => b.id === `${beachId}:overbookings`);
    expect((await banner())?.detail).toContain("OTA-COMING");
    expect((await banner())?.detail).not.toContain("OTA-PAST");
    await prisma.channelInboundBooking.update({ where: { id: coming.id }, data: { acknowledgedAt: new Date() } });
    expect(await banner()).toBeUndefined();
  });

  it("shows a background job only when its latest run failed, and never the channel manager's", async () => {
    const run = (jobName: string, status: string) =>
      prisma.jobRun.create({ data: { enterpriseId, jobName, status, error: status === "FAILED" ? "It broke" : null, finishedAt: new Date() } });
    const failed = async () => (await overviewFor(adminId)).banners.filter((b) => b.id.startsWith("enterprise:job:"));
    await run("night-audit-scheduled", "SUCCEEDED");
    await run("channel-ari-push", "FAILED");
    expect(await failed()).toEqual([]);
    await run("night-audit-scheduled", "FAILED");
    const [job] = await failed();
    expect(job).toMatchObject({ id: "enterprise:job:night-audit-scheduled", severity: "critical" });
    expect(job.href).toBeUndefined();
  });

  it("warns that scheduled jobs stopped only when a property relies on a scheduled Night Audit", async () => {
    const stalled = async () => (await overviewFor(adminId)).banners.find((b) => b.id === "enterprise:scheduler");
    // Old runs, but no property schedules its audit: nothing to warn about.
    await prisma.jobRun.updateMany({ where: { enterpriseId }, data: { startedAt: new Date(Date.now() - 2 * 3600_000) } });
    expect(await stalled()).toBeUndefined();

    await prisma.propertySettings.upsert({
      where: { propertyId: beachId },
      update: { autoAuditEnabled: true },
      create: { propertyId: beachId, autoAuditEnabled: true },
    });
    const banner = await stalled();
    expect(banner?.severity).toBe("critical");
    expect(banner?.detail).toContain("2 hours ago");

    // A fresh run clears it.
    await prisma.jobRun.create({ data: { enterpriseId, jobName: "channel-keepalive", status: "SUCCEEDED", finishedAt: new Date() } });
    expect(await stalled()).toBeUndefined();
    await prisma.propertySettings.update({ where: { propertyId: beachId }, data: { autoAuditEnabled: false } });
  });

  it("shows a single-property admin their own property only, and nothing enterprise-level", async () => {
    const { banners, channels } = await overviewFor(lagoonAdminId);
    expect(banners.length).toBeGreaterThan(0);
    expect(banners.every((b) => b.id.startsWith(`${lagoonId}:`))).toBe(true);
    expect(channels?.map((c) => c.propertyId)).toEqual([lagoonId]);
  });

  it("says email is not set up only when neither own SMTP nor the Uppsolut Mail Service can send", async () => {
    // No SMTP of its own and no service: guest mail is blocked — the banner is right.
    expect((await overviewFor(adminId)).banners.some((b) => b.id === "enterprise:smtp")).toBe(true);
    // Granted the Uppsolut Mail Service (PLATFORM_EMAIL): mail goes through it, so there is
    // nothing for the enterprise to set up (resolveEnterpriseSender, src/lib/mail-sender.ts).
    await prisma.enterpriseAddonAccess.create({ data: { enterpriseId, module: "PLATFORM_EMAIL", enabled: true } });
    expect((await overviewFor(adminId)).banners.some((b) => b.id === "enterprise:smtp")).toBe(false);
    await prisma.enterpriseAddonAccess.deleteMany({ where: { enterpriseId, module: "PLATFORM_EMAIL" } });
  });
});
