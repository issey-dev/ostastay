import { prisma } from "@/lib/db";
import { ForbiddenError } from "@/lib/scope";
import { hasCredentials } from "@/lib/channels/core/credentials";
import { getProviderContext, isRateLimitPaused } from "@/lib/channels/connection";
import { BLOCKED_BY_LICENCE, isProviderLicensed } from "@/lib/channels/licence";
import { recordPushOutcome } from "@/lib/channels/push-batches";
import { computeChannelAvailability, resolveWindow } from "@/lib/channels/sync";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";

// The outbound push — the first thing in this integration that actually reaches an OTA.
//
// Everything before it computed, logged or configured; nothing left the building. From here
// a mistake is visible to guests, so the guards below are not defensive padding, they are
// the feature.

// How far ahead inventory is published by default. A full year — the owner wants the
// channel manager carrying a year of availability at all times, refreshed daily by
// channelAriPushJob (src/lib/jobs/index.ts) rather than the 60-day window this used to be.
export const PUSH_WINDOW_DAYS = 365;

export type PushResult = {
  linkId: string;
  propertyName: string;
  /** SENT: accepted, but the vendor confirms later (push-batches.ts). PARTIAL: some values were
   *  refused. PUSHED: confirmed in full. */
  status: "PUSHED" | "SENT" | "PARTIAL" | "DRY_RUN" | "SKIPPED" | "FAILED";
  reason?: string;
  roomTypeCount: number;
  nightCount: number;
  /** Only populated for a dry run — the exact body that WOULD be sent, in the connected
   *  provider's own wire format (opaque here by design; see src/lib/channels/provider.ts). */
  payload?: unknown;
};

type PushRequest = {
  enterpriseId: string;
  linkId: string;
  dryRun?: boolean;
  days?: number;
  /** Window start, same format resolveWindow() already accepts. Null/omitted means today —
   *  the on-demand Hub actions (Rate Plan/Inventory tabs) pass an operator-chosen range. */
  from?: string | null;
};

// One push at a time per link. Counts are absolute, so an older push finishing last (it was
// waiting out a throttle, say) would put a room sold in the meantime back on sale. Each push
// works out its counts only when its turn comes. In memory, because the app runs as one process
// (DEPLOY.md); with several, this must move to the database. On globalThis so every route's
// bundle shares it.
type LinkQueue = { tail: Promise<unknown>; waiting: Map<string, Promise<PushResult>> };
const g = globalThis as unknown as { channelPushQueues?: Map<string, LinkQueue> };
const queues = (g.channelPushQueues ??= new Map());

/** Push availability for one link, after any push already running for it. See pushNow(). */
export async function pushAvailabilityForLink(opts: PushRequest): Promise<PushResult> {
  if (opts.dryRun) return pushNow(opts);

  const queue: LinkQueue = queues.get(opts.linkId) ?? { tail: Promise.resolve(), waiting: new Map() };
  queues.set(opts.linkId, queue);
  // The same push already waiting has not read anything yet, so it will cover this one too.
  const key = JSON.stringify([opts.enterpriseId, opts.from ?? null, opts.days ?? null]);
  const waiting = queue.waiting.get(key);
  if (waiting) return waiting;

  const turn = queue.tail.then(() => {
    queue.waiting.delete(key);
    return pushNow(opts);
  });
  queue.waiting.set(key, turn);
  const tail = turn.catch(() => undefined).then(() => {
    if (queue.tail === tail) queues.delete(opts.linkId);
  });
  queue.tail = tail;
  return turn;
}

/**
 * Push availability for one link.
 *
 * Refuses, rather than pushes, when:
 *  - sharing is off. `syncEnabled` is the operator's explicit consent to publish, and it is
 *    checked HERE as well as in the UI — a job, a retry or a future caller must not be able
 *    to publish a property nobody turned on.
 *  - the connection has no credentials.
 *  - the plan contains no room types. An empty payload is not a harmless no-op: it would be
 *    a push that says nothing while looking like a success, hiding a broken mapping.
 *
 * `dryRun` returns the payload without sending. That is the only way to see the exact body
 * before it goes to an OTA, and the payload shape is not yet verified against a live
 * account (see the provider's payload.ts), so it matters.
 */
async function pushNow(opts: PushRequest): Promise<PushResult> {
  const { enterpriseId, linkId, dryRun = false } = opts;

  const link = await prisma.channelPropertyLink.findUnique({
    where: { id: linkId },
    include: {
      connection: {
        select: {
          id: true,
          enterpriseId: true,
          name: true,
          accountId: true,
          credentials: true,
          refreshToken: true,
          provider: true,
          rateLimitPauseThreshold: true,
          rateLimitRemaining: true,
          rateLimitResetsAt: true,
        },
      },
      property: { select: { name: true } },
    },
  });
  if (!link || link.connection.enterpriseId !== enterpriseId) {
    throw new ForbiddenError("Link not found");
  }

  const base = { linkId, propertyName: link.property.name };
  const provider = getProvider(link.connection.provider);

  // A dry run is allowed while sharing is off — inspecting what WOULD be sent before
  // enabling is exactly the point. A real push is not.
  if (!dryRun && !link.syncEnabled) {
    return { ...base, status: "SKIPPED", reason: "Sharing is off for this property", roomTypeCount: 0, nightCount: 0 };
  }
  if (provider.retired) {
    return { ...base, status: "SKIPPED", reason: RETIRED_MESSAGE, roomTypeCount: 0, nightCount: 0 };
  }
  if (!dryRun && provider.capabilities.syncDirection === "PULL") {
    return { ...base, status: "SKIPPED", reason: `${provider.displayName} reads availability from here itself`, roomTypeCount: 0, nightCount: 0 };
  }
  if (!dryRun && !(await isProviderLicensed(enterpriseId, provider.id))) {
    return { ...base, status: "SKIPPED", reason: BLOCKED_BY_LICENCE, roomTypeCount: 0, nightCount: 0 };
  }
  if (!hasCredentials(link.connection)) {
    return { ...base, status: "SKIPPED", reason: "Connection has no credentials", roomTypeCount: 0, nightCount: 0 };
  }
  // A dry run computes only, never calls the vendor, so it never touches the shared credit pool
  // and is exempt from the operator's self-throttle floor.
  if (!dryRun && isRateLimitPaused(link.connection)) {
    return {
      ...base,
      status: "SKIPPED",
      reason: `Paused — ${provider.displayName} rate-limit credits at or below the configured threshold (${link.connection.rateLimitRemaining} remaining)`,
      roomTypeCount: 0,
      nightCount: 0,
    };
  }

  const { from, to } = resolveWindow(opts.from ?? null, opts.days ?? PUSH_WINDOW_DAYS);
  const plan = await computeChannelAvailability({ enterpriseId, linkId, from, to });
  const { payload, roomTypeCount, nightCount } = provider.buildAvailabilityPayload(plan);

  if (roomTypeCount === 0) {
    return {
      ...base,
      status: "SKIPPED",
      reason: "No room types are mapped and shared",
      roomTypeCount: 0,
      nightCount: 0,
    };
  }

  if (dryRun) {
    return { ...base, status: "DRY_RUN", roomTypeCount, nightCount, payload };
  }

  try {
    // Renews the credentials when needed, which also resets the provider's idle clock — so a
    // property that is actively syncing keeps its own credentials alive without the keep-alive
    // job having to.
    const outcome = await provider.push(payload, await getProviderContext(link.connection.id));
    if (outcome.state === "CONFIRMED") return { ...base, status: "PUSHED", roomTypeCount, nightCount };

    await recordPushOutcome(link.connection.id, outcome);
    return outcome.state === "PENDING"
      ? { ...base, status: "SENT", reason: `Waiting for ${provider.displayName} to confirm`, roomTypeCount, nightCount }
      : { ...base, status: "PARTIAL", reason: `${provider.displayName} refused some values: ${outcome.refused}`, roomTypeCount, nightCount };
  } catch (e) {
    // Never rethrows: a push failure for one property must not abort a job sweeping the
    // rest, and the exchange log already carries the detail. The provider's own log sink
    // has recorded the failed exchange before this point.
    return { ...base, status: "FAILED", reason: provider.toConnectionError(e), roomTypeCount, nightCount };
  }
}

/**
 * Push every link that is actually sharing, for one enterprise. Used by the scheduled job.
 *
 * Sequential for the same reason the job runner is: these are outbound calls to a
 * rate-limited provider, and firing them at every property at once is how an integration
 * gets throttled.
 */
export async function pushAllEnabledLinks(enterpriseId: string): Promise<PushResult[]> {
  const links = await prisma.channelPropertyLink.findMany({
    where: { syncEnabled: true, connection: { enterpriseId } },
    select: { id: true },
  });

  const results: PushResult[] = [];
  for (const l of links) {
    results.push(await pushAvailabilityForLink({ enterpriseId, linkId: l.id }));
  }
  return results;
}

/**
 * Publish one property's availability right now, outside the scheduled sweep.
 *
 * Used when something must reach the channel immediately — a stop sale being set or lifted
 * is the case that matters: the sweep alone would leave the OTAs selling a closed night until
 * its next run. Fire-and-forget by design: it never throws and never delays the caller, and a
 * failed or skipped push (sharing off, no credentials, rate-limit pause) is simply picked up
 * by the next sweep. pushAvailabilityForLink itself refuses to publish an unshared property.
 */
export async function pushPropertyNow(propertyId: string): Promise<void> {
  try {
    const property = await prisma.property.findUnique({ where: { id: propertyId }, select: { enterpriseId: true } });
    if (!property) return;
    const links = await prisma.channelPropertyLink.findMany({
      where: { propertyId, syncEnabled: true, connection: { enterpriseId: property.enterpriseId } },
      select: { id: true },
    });
    for (const l of links) {
      await pushAvailabilityForLink({ enterpriseId: property.enterpriseId, linkId: l.id });
    }
  } catch (e) {
    console.error("[channels] immediate push failed; the scheduled sweep will retry", e);
  }
}
