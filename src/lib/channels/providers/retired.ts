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
    // Nothing reads these for a provider that can no longer run; the values are the inert ones.
    capabilities: {
      auth: "API_KEY",
      partnerAccount: false,
      pushConfirmation: "IMMEDIATE",
      rateMapping: "PER_PLAN",
      restrictions: [],
      catalog: false,
      goLive: false,
      webhookAuth: "URL_TOKEN",
      directBookings: false,
      syncDirection: "PUSH",
      bookingAck: false,
      inventoryModel: "ROOM_TYPE",
      pricingModel: "PER_ROOM",
      unpricedNights: "LEFT_AS_IS",
      sendsCardData: false,
    },
    rateIdLabel: "Channel rate ID",

    connect: async () => refuse(),
    authorize: async () => refuse(),
    checkCredentials: async () => refuse(),
    // Nothing left to keep alive, so the keep-alive job must not report it as failing.
    credentialHealth: () => null,
    toConnectionError: (e) => (e instanceof Error ? e.message : "Unknown error"),

    buildAvailabilityPayload: () => refuse(),
    push: async () => refuse(),
    isValidRateId: () => false,

    fetchRecentBookings: async () => refuse(),
    extractBookings: () => [],
    parseBooking: (): ParsedBooking => refuse(),
    // Stored bookings are still read, and a cancelled one must never count as holding a room.
    isCancelledStatus: (status) => status !== null && /^cancell?ed$/i.test(status.trim()),
  };
}
