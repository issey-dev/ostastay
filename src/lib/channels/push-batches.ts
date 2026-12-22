import { prisma } from "@/lib/db";
import { getProviderContext, isRateLimitPaused, makeLogSink } from "@/lib/channels/connection";
import type { PushCheck, PushOutcome } from "@/lib/channels/provider";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";

// "Sent" is not "held". Some vendors accept a push at once and apply it later, and may refuse
// some of its values. Those pushes are kept here and asked about until the vendor gives a final
// answer. A push confirmed on the spot leaves no row.

/** A push the vendor has said nothing final about for this long is treated as failed. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;

export async function recordPushOutcome(
  connectionId: string,
  outcome: Exclude<PushOutcome, { state: "CONFIRMED" }>
): Promise<void> {
  await prisma.channelPushBatch.create({
    data:
      outcome.state === "PENDING"
        ? { connectionId, state: "PENDING", providerRef: outcome.ref }
        : { connectionId, state: "PARTIAL", refusedSummary: outcome.refused, checkedAt: new Date() },
  });
}

export type PushCheckResult = { batchId: string; connectionName: string; state: PushCheck["state"] };

/** Ask about every unconfirmed push of one enterprise. Never throws for a vendor failure. */
export async function checkPendingPushes(enterpriseId: string): Promise<PushCheckResult[]> {
  const batches = await prisma.channelPushBatch.findMany({
    where: { state: "PENDING", connection: { enterpriseId } },
    include: { connection: true },
    orderBy: { sentAt: "asc" },
  });

  const results: PushCheckResult[] = [];
  for (const batch of batches) {
    const provider = getProvider(batch.connection.provider);
    let check: PushCheck = { state: "PENDING" };

    if (provider.retired) {
      check = { state: "FAILED", reason: RETIRED_MESSAGE };
    } else if (!provider.checkPush || !batch.providerRef) {
      check = { state: "FAILED", reason: "This push cannot be checked" };
    } else if (!isRateLimitPaused(batch.connection)) {
      try {
        check = await provider.checkPush(batch.providerRef, await getProviderContext(batch.connectionId));
      } catch (e) {
        // Could not ask, which says nothing about the push itself: try again next time.
        console.error("[channels] push check failed", provider.toConnectionError(e));
      }
    }
    if (check.state === "PENDING" && Date.now() - batch.sentAt.getTime() > GIVE_UP_AFTER_MS) {
      check = { state: "FAILED", reason: `${provider.displayName} never confirmed this push` };
    }

    const refused = check.state === "PARTIAL" ? check.refused : check.state === "FAILED" ? check.reason : null;
    await prisma.channelPushBatch.update({
      where: { id: batch.id },
      data: { state: check.state, checkedAt: new Date(), refusedSummary: refused },
    });
    if (refused) {
      // Every request of the push succeeded, so without this the exchange log would look clean.
      const { connection } = batch;
      await makeLogSink({ enterpriseId, propertyId: connection.propertyId, connectionId: connection.id, connectionName: connection.name })({
        direction: "OUTBOUND", operation: "ari.push.refused", endpoint: "-", ok: false, httpStatus: null, latencyMs: 0,
        requestSummary: `Push sent ${batch.sentAt.toISOString()}`, responseSummary: "", errorMessage: refused,
      });
    }
    results.push({ batchId: batch.id, connectionName: batch.connection.name, state: check.state });
  }
  return results;
}

/** Drop finished batches older than the sync log keeps its entries. */
export async function prunePushBatches(enterpriseId: string, olderThanDays: number): Promise<void> {
  await prisma.channelPushBatch.deleteMany({
    where: {
      connection: { enterpriseId },
      state: { not: "PENDING" },
      sentAt: { lt: new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000) },
    },
  });
}
