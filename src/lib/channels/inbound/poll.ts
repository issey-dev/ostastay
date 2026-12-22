import { prisma } from "@/lib/db";
import { hasCredentials, HAS_CREDENTIALS_WHERE } from "@/lib/channels/core/credentials";
import { getValidAccessToken, makeLogSink, isRateLimitPaused } from "@/lib/channels/connection";
import { ingestBookings } from "@/lib/channels/inbound/ingest";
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
  status: "POLLED" | "SKIPPED" | "FAILED";
  reason?: string;
  received: number;
  created: number;
  updated: number;
  overbookings: number;
  /** Bookings whose arrival changed what is left to sell (see IngestResult.inventoryChanged). */
  inventoryChanged: number;
};

/**
 * Poll one connection for recent bookings.
 *
 * The window, in priority order: an explicit `lookbackHours` (the deep-resync path —
 * one-off, never persisted), else the connection's stored pollLookbackHours, else the
 * built-in default. An explicit value is bounded by the resync ceiling, not the stored
 * one, because a deliberate catch-up is exactly when a huge window is legitimate.
 *
 * ⚠️ Beds24's query parameter and response shape are NOT verified against a live account
 * (see providers/beds24/parse.ts). Its extractBookings() accepts several plausible envelopes
 * for that reason, and the raw response is logged so the real shape is recoverable.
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
      refreshToken: true,
      provider: true,
      rateLimitPauseThreshold: true,
      rateLimitRemaining: true,
      rateLimitResetsAt: true,
      pollLookbackHours: true,
      propertyId: true,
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

  const base = { connectionId, connectionName: connection.name, received: 0, created: 0, updated: 0, overbookings: 0, inventoryChanged: 0 };

  const provider = getProvider(connection.provider);
  if (provider.retired) {
    return { ...base, status: "SKIPPED", reason: RETIRED_MESSAGE };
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

  const sink = makeLogSink({
    enterpriseId: connection.enterpriseId,
    propertyId: connection.propertyId,
    connectionName: connection.name,
    connectionId: connection.id,
  });
  const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);

  try {
    const accessToken = await getValidAccessToken(connection.id);
    const body = await provider.fetchRecentBookings(accessToken, since, sink);
    const bookings = provider.extractBookings(body);
    const results = await ingestBookings({
      enterpriseId: connection.enterpriseId,
      connectionId: connection.id,
      bookings,
      source: "POLL",
      parse: provider.parseBooking,
      isCancelled: provider.isCancelledStatus,
    });

    return {
      ...base,
      status: "POLLED",
      received: bookings.length,
      created: results.filter((r) => r.status === "CREATED").length,
      updated: results.filter((r) => r.status === "UPDATED").length,
      overbookings: results.filter((r) => r.isOverbooking).length,
      inventoryChanged: results.filter((r) => r.inventoryChanged).length,
    };
  } catch (e) {
    // Never rethrows — one unreachable connection must not stop the sweep.
    return { ...base, status: "FAILED", reason: provider.toConnectionError(e) };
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
