import * as beds24 from "./client";
import { buildCalendarPayload, countNights, isValidPriceSlot, MAX_PRICE_SLOTS } from "./payload";
import { parseBeds24Booking, extractBookings, isCancelledStatus } from "./parse";
import { beds24Info } from "./info";
import type { AuthorizeResult, ChannelProvider } from "@/lib/channels/provider";
import type { StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import { ChannelAuthError } from "@/lib/channels/core/errors";

// Beds24 implementation of ChannelProvider. It adapts the already-verified Beds24
// client and wire-format modules to the provider-agnostic shape everything else in
// src/lib/channels depends on, and reimplements nothing.

// Stored credentials: { refreshToken, accessToken?, accessTokenExpiresAt? (ISO) }.

async function mint(creds: StoredCredentials, sink?: ChannelLogSink): Promise<AuthorizeResult> {
  if (!creds.refreshToken) throw new ChannelAuthError("Connection has no stored credentials");
  const fresh = await beds24.refreshAccessToken(creds.refreshToken, sink);
  return {
    auth: fresh.accessToken,
    refreshed: {
      refreshToken: creds.refreshToken,
      accessToken: fresh.accessToken,
      accessTokenExpiresAt: fresh.accessTokenExpiresAt.toISOString(),
    },
  };
}

export const beds24Provider: ChannelProvider = {
  id: beds24Info.id,
  displayName: beds24Info.displayName,
  retired: false,
  capabilities: {
    auth: "REFRESH_TOKEN",
    // Each property has its own token, even on the Uppsolut master account.
    partnerAccount: false,
    pushConfirmation: "IMMEDIATE",
    rateMapping: "PER_PLAN",
    restrictions: ["STOP_SELL"],
    catalog: false,
    goLive: false,
    webhookAuth: "URL_TOKEN",
    directBookings: false,
    syncDirection: "PUSH",
    bookingAck: false,
    inventoryModel: "ROOM_TYPE",
    pricingModel: "PER_ROOM",
    unpricedNights: "LEFT_AS_IS",
    sendsCardData: true,
  },
  rateIdLabel: `Price slot (1–${MAX_PRICE_SLOTS})`,

  async connect(input, sink) {
    const tokens = await beds24.exchangeInviteCode(input.inviteCode, sink);
    return {
      refreshToken: tokens.refreshToken,
      ...(tokens.accessToken
        ? { accessToken: tokens.accessToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt.toISOString() }
        : {}),
    };
  },
  async authorize(creds, sink) {
    const expiresAt = creds.accessTokenExpiresAt ? new Date(creds.accessTokenExpiresAt) : null;
    if (creds.accessToken && !beds24.isAccessTokenStale(expiresAt)) return { auth: creds.accessToken };
    // Also what keeps the refresh token alive: using it resets Beds24's 30-day idle clock.
    return mint(creds, sink);
  },
  checkCredentials: mint,
  credentialHealth: (lastRefreshedAt) => ({
    idleDays: beds24.REFRESH_TOKEN_IDLE_DAYS,
    expiresInDays: beds24.daysUntilRefreshTokenExpiry(lastRefreshedAt),
    needsKeepAlive: beds24.needsKeepAlive(lastRefreshedAt),
  }),
  toConnectionError: beds24.toConnectionError,

  buildAvailabilityPayload(plan) {
    const payload = buildCalendarPayload(plan);
    return { payload, roomTypeCount: payload.length, nightCount: countNights(payload) };
  },
  async push(payload, ctx) {
    await beds24.pushCalendar(ctx.auth, payload, ctx.sink);
    return { state: "CONFIRMED" };
  },
  isValidRateId: isValidPriceSlot,

  fetchRecentBookings: (since, ctx) => beds24.fetchBookings(ctx.auth, since, ctx.sink),
  extractBookings,
  parseBooking: parseBeds24Booking,
  isCancelledStatus,
};
