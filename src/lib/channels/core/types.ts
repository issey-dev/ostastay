// Shapes shared by the sync engine and every channel-manager provider. No vendor's wire
// format belongs here; those live in src/lib/channels/providers/<vendor>/.

/** The vendor account's API allowance, as last seen on a real response. Not queried
 *  separately: whatever the most recent call saw IS the current state. */
export type RateLimitInfo = {
  total: number;
  remaining: number;
  resetsInSec: number;
};

/** One record of a single exchange, already redacted and safe to persist. Clients emit these
 *  through a sink rather than writing them, so they keep no database dependency;
 *  src/lib/channels/connection.ts supplies the sink that turns them into ChannelSyncLog rows. */
export type ChannelCallLog = {
  direction: "OUTBOUND" | "INBOUND";
  operation: string;
  endpoint: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  requestSummary: string;
  responseSummary: string;
  errorMessage: string | null;
  /** Absent when the response carried no rate-limit reading (e.g. a network failure never
   *  reached the vendor at all, so there is nothing to read). */
  rateLimit?: RateLimitInfo | null;
};

export type ChannelLogSink = (entry: ChannelCallLog) => void | Promise<void>;

/** A vendor's booking, normalised into the shape this system understands. */
export type ParsedBooking = {
  externalBookingId: string | null;
  externalRoomId: string | null;
  channelName: string | null;
  channelStatus: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestEmail: string | null;
  arrival: Date | null;
  departure: Date | null;
  adults: number | null;
  children: number | null;
  totalAmount: number | null;
  currency: string | null;
  /** DIRECT: made on the hotel's own website. Absent means OTA. */
  kind?: "OTA" | "DIRECT";
  /** The vendor's rate plan, when it names one. */
  externalRatePlanId?: string | null;
  /** The vendor's revision number for this booking, when it has one. */
  version?: number | null;
  /** Populated when something required is missing or unusable. */
  problem: string | null;
};
