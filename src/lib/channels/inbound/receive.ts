import { getProviderContext } from "@/lib/channels/connection";
import { ingestBookings, type IngestResult, type IngestSource } from "@/lib/channels/inbound/ingest";
import type { ChannelProvider, ProviderContext } from "@/lib/channels/provider";

/**
 * Store what a channel manager sent (webhook or poll) and, for a vendor that re-sends a booking
 * until we confirm it, confirm each one.
 *
 * Confirmation comes strictly AFTER storage: once the vendor has it, it never sends that booking
 * again, so confirming something we failed to store would lose a guest's booking. A failed
 * confirmation is harmless: the vendor re-sends and ingestion is idempotent.
 */
export async function receiveBookings(opts: {
  connection: { id: string; enterpriseId: string };
  provider: ChannelProvider;
  payload: unknown;
  source: IngestSource;
  /** Reused when the caller already has one; otherwise fetched only if something needs confirming. */
  context?: ProviderContext;
}): Promise<IngestResult[]> {
  const { connection, provider, source } = opts;
  const bookings = provider.extractBookings(opts.payload);
  if (bookings.length === 0) return [];

  const results = await ingestBookings({
    enterpriseId: connection.enterpriseId,
    connectionId: connection.id,
    bookings,
    source,
    parse: provider.parseBooking,
    isCancelled: provider.isCancelledStatus,
  });

  if (provider.capabilities.bookingAck && provider.acknowledgeBooking) {
    // STALE counts as stored: a newer revision of it already is.
    const stored = bookings.filter((_, i) => results[i].status !== "REJECTED");
    try {
      const context = stored.length > 0 ? (opts.context ?? (await getProviderContext(connection.id))) : null;
      for (const raw of context ? stored : []) {
        await provider
          .acknowledgeBooking(raw, context!)
          .catch((e) => console.error("[channels] booking not confirmed", provider.toConnectionError(e)));
      }
    } catch (e) {
      console.error("[channels] bookings not confirmed", provider.toConnectionError(e));
    }
  }
  return results;
}
