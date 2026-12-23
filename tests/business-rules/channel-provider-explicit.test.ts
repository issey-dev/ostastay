import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { randomBytes } from "crypto";

process.env.SECRETS_ENCRYPTION_KEY = "test-channel-provider-explicit-key";

const { prisma } = await import("@/lib/db");
const { connectProperty, makeChannelProperty, channelTarget } = await import("../helpers/channel");
const { connectedPropertyIds } = await import("@/lib/channels/status");
const { createConnection, listAllConnections, testConnection } = await import("@/lib/channels/connection");
const { pushAvailabilityForLink } = await import("@/lib/channels/push");
const { pollConnection } = await import("@/lib/channels/inbound/poll");
const { hashWebhookToken } = await import("@/lib/channels/webhook-token");
const { RETIRED_MESSAGE } = await import("@/lib/channels/providers/retired");
const webhookRoute = await import("@/app/api/channels/webhook/[token]/route");

// No channel manager is the default, and one whose code was removed displays but never acts
// (.agents/docs/CHANNEL_PROVIDERS_PLAN.md, "Removing a vendor").

let enterpriseId: string;

beforeAll(async () => {
  const slug = `prov-${randomBytes(4).toString("hex")}`;
  enterpriseId = (await prisma.enterprise.create({ data: { name: "Provider Test", slug } })).id;
});
afterEach(() => vi.unstubAllGlobals());

describe("connections name their channel manager", () => {
  it("refuses an unknown one before the single-use invite code is spent", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const target = await channelTarget(enterpriseId);
    for (const provider of ["", "OLDCM"]) {
      await expect(createConnection({ ...target, provider, name: "X", setup: { inviteCode: "x" } })).rejects.toThrow(/supported channel manager/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the database has no default either", async () => {
    const rows = await prisma.$queryRaw<{ column_default: string | null }[]>`
      SELECT column_default FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'ChannelConnection' AND column_name = 'provider'`;
    expect(rows).toEqual([{ column_default: null }]);
  });
});

describe("a connection to a retired channel manager", () => {
  it("still displays, while the push, poll, check and webhook refuse without calling out", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const property = await makeChannelProperty(enterpriseId);
    const token = randomBytes(16).toString("hex");
    const { connection, link } = await connectProperty(property.id, {
      syncEnabled: true,
      connection: { provider: "OLDCM", webhookTokenHash: hashWebhookToken(token) },
    });

    expect((await listAllConnections(connection.id))[0]).toMatchObject({ provider: "OLDCM", needsKeepAlive: false, retired: true });
    expect(await connectedPropertyIds([property.id])).toEqual(new Set());
    expect(await pushAvailabilityForLink({ enterpriseId, linkId: link.id })).toMatchObject({ status: "SKIPPED", reason: RETIRED_MESSAGE });
    expect(await pollConnection(connection.id)).toMatchObject({ status: "SKIPPED", reason: RETIRED_MESSAGE });
    expect((await testConnection(connection.id)).lastError).toBe(RETIRED_MESSAGE);

    const res = await webhookRoute.POST(
      new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ id: 1 }) }),
      { params: Promise.resolve({ token }) }
    );
    expect(res.status).toBe(410);
    expect(await prisma.channelInboundBooking.count({ where: { connectionId: connection.id } })).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
