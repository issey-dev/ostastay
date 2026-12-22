import { ChannelApiError } from "@/lib/channels/core/errors";
import type { ParsedBooking } from "@/lib/channels/core/types";
import type { ChannelProvider } from "@/lib/channels/provider";

export const RETIRED_MESSAGE = "This channel manager is no longer supported";

const refuse = (): never => {
  throw new ChannelApiError(RETIRED_MESSAGE, 0);
};

/**
 * Stands in for a channel manager whose code has been removed. Reading history works (names,
 * statuses, expiry); anything that would talk to the vendor or accept new data refuses.
 */
export function retiredProvider(id: string, displayName: string): ChannelProvider {
  return {
    id,
    displayName,
    retired: true,
    refreshTokenIdleDays: 0,
    rateIdLabel: "Channel rate ID",

    exchangeInviteCode: async () => refuse(),
    refreshAccessToken: async () => refuse(),
    isAccessTokenStale: () => true,
    daysUntilRefreshTokenExpiry: () => null,
    // Nothing left to keep alive, so the keep-alive job must not report it as failing.
    needsKeepAlive: () => false,
    toConnectionError: (e) => (e instanceof Error ? e.message : "Unknown error"),

    buildAvailabilityPayload: () => refuse(),
    pushAvailability: async () => refuse(),
    isValidRateId: () => false,

    fetchRecentBookings: async () => refuse(),
    extractBookings: () => [],
    parseBooking: (): ParsedBooking => refuse(),
    // Stored bookings are still read, and a cancelled one must never count as holding a room.
    isCancelledStatus: (status) => status !== null && /^cancell?ed$/i.test(status.trim()),
  };
}
