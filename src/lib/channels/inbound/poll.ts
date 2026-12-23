import { prisma } from "@/lib/db";
import { hasCredentials, HAS_CREDENTIALS_WHERE } from "@/lib/channels/core/credentials";
import { CONNECTION_STATUS, getProviderContext, isRateLimitPaused, recordExchange } from "@/lib/channels/connection";
import { BLOCKED_BY_LICENCE, isProviderLicensed } from "@/lib/channels/licence";
import { receiveBookings } from "@/lib/channels/inbound/receive";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";

// The polling half of inbound.
//
// Webhooks are the fast path; this is the safety net. Vendors themselves endorse using both,
// and the reason is simple: a webhook that is never delivered leaves no trace anywhere. A
// missed booking is a guest arriving to a room nobody knows about, which is exactly the
// failure that must not depend on a single delivery succeeding.
//
// Deliberately re-reads an OVERLAPPING window rather than tracking a high-water mark. The
// overlap costs nothing because ingestion is idempotent on the channel's booking id, and it
// covers the cases a watermark misses: clock skew between systems, a booking modified after
// it was first seen, and anything that arrived during a deployment.

/** How far back each poll looks when the connection has no override. Generous on
 *  purpose — see the note above. */
export const POLL_LOOKBACK_HOURS = 48;

/** Ceiling on a one-off deep resync: 365 days. Effectively "everything the vendor will still
 *  return", while keeping the parameter an intentional number rather than unbounded.
 *  (The much lower ceiling on the STORED per-connection window lives with its setter —
 *  see setPollLookbackHours in src/lib/channels/connection.ts.) */
export const MAX_RESYNC_LOOKBACK_HOURS = 8760;

export type PollResult = {
  connectionId: string;
  connectionName: string;
  provider: string;
  status: "POLLED" | "SKIPPED" | "FAILED";
  reason?: string;
  received: number;
  created: number;
  updated: number;
  overbookings: number;
  /** Bookings whose arrival changed what is left to sell (see IngestResult.inventoryChanged). */
  inventoryChanged: number;
  /** It worked until now: the caller tells Osta. */
  newlyFailing?: { error: string };
};

/**
 * Poll one connection for recent bookings.
 *
 * The window, in priority order: an explicit `lookbackHours` (the deep-resync path —
 * one-off, never persisted), else the connection's stored pollLookbackHours, else the
 * built-in default. An explicit value is bounded by the resync ceiling, not the stored
 * one, because a deliberate catch-up is exactly when a huge window is legitimate.
 *
 * It also keeps the connection's status honest (recordExchange): this is the one exchange every
 * connection makes on a schedule.
 */
export async function pollConnection(
  connectionId: string,
  opts?: { lookbackHours?: number }
): Promise<PollResult> {
  const connection = await prisma.channelConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      enterpriseId: true,
      name: true,
      accountId: true,
      credentials: true,
      refreshToken: true,
      provider: true,
      status: true,
      rateLimitPauseThreshold: true,
      rateLimitRemaining: true,
      rateLimitResetsAt: true,
      pollLookbackHours: true,
    },
  });
  if (!connection) throw new Error("Connection not found");

  const lookbackHours = (() => {
    if (opts?.lookbackHours !== undefined) {
      if (!Number.isInteger(opts.lookbackHours) || opts.lookbackHours < 1 || opts.lookbackHours > MAX_RESYNC_LOOKBACK_HOURS) {
        throw new Error(`Lookback must be a whole number of hours between 1 and ${MAX_RESYNC_LOOKBACK_HOURS}`);
      }
      return opts.lookbackHours;
    }
    return connection.pollLookbackHours ?? POLL_LOOKBACK_HOURS;
  })();

  const base = { connectionId, connectionName: connection.name, provider: connection.provider, received: 0, created: 0, updated: 0, overbookings: 0, inventoryChanged: 0 };

  const provider = getProvider(connection.provider);
  if (provider.retired) {
    return { ...base, status: "SKIPPED", reason: RETIRED_MESSAGE };
  }
  if (!(await isProviderLicensed(connection.enterpriseId, provider.id))) {
    return { ...base, status: "SKIPPED", reason: BLOCKED_BY_LICENCE };
  }
  if (!hasCredentials(connection)) {
    return { ...base, status: "SKIPPED", reason: "Connection has no credentials" };
  }
  if (isRateLimitPaused(connection)) {
    return {
      ...base,
      status: "SKIPPED",
      reason: `Paused — ${provider.displayName} rate-limit credits at or below the configured threshold (${connection.rateLimitRemaining} remaining)`,
    };
  }

  const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);

  try {
    const context = await getProviderContext(connection.id);
    const payload = await provider.fetchRecentBookings(since, context);
    await recordExchange(connection.id);
    const results = await receiveBookings({ connection, provider, payload, source: "POLL", context });

    return {
      ...base,
      status: "POLLED",
      received: results.length,
      created: results.filter((r) => r.status === "CREATED").length,
      updated: results.filter((r) => r.status === "UPDATED").length,
      overbookings: results.filter((r) => r.isOverbooking).length,
      inventoryChanged: results.filter((r) => r.inventoryChanged).length,
    };
  } catch (e) {
    // Never rethrows — one unreachable connection must not stop the sweep.
    const reason = provider.toConnectionError(e);
    const failing = await recordExchange(connection.id, e);
    const newlyFailing = failing && connection.status === CONNECTION_STATUS.CONNECTED ? { error: reason } : undefined;
    return { ...base, status: "FAILED", reason, newlyFailing };
  }
}

/** Poll every credentialled connection for one enterprise. */
export async function pollAllConnections(enterpriseId: string): Promise<PollResult[]> {
  const connections = await prisma.channelConnection.findMany({
    where: { enterpriseId, ...HAS_CREDENTIALS_WHERE },
    select: { id: true },
  });

  const results: PollResult[] = [];
  for (const c of connections) {
    results.push(await pollConnection(c.id));
  }
  return results;
}
