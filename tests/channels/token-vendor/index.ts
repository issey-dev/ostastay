import * as tokenCm from "./client";
import { buildCalendarPayload, countNights, isValidPriceSlot, MAX_PRICE_SLOTS } from "./payload";
import { parseTokenCmBooking, extractBookings, isCancelledStatus } from "./parse";
import { tokenCmInfo } from "./info";
import type { AuthorizeResult, ChannelProvider } from "@/lib/channels/provider";
import type { StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import { ChannelAuthError } from "@/lib/channels/core/errors";

// A channel manager that exists only in tests: each property's own invite code and expiring
// refresh token, a secret in the webhook URL, numbered price slots per plan. It is the Beds24
// provider (removed 2026-12-22) under another name, kept because ZimmerStack uses none of that
// and the next vendor may.

// Stored credentials: { refreshToken, accessToken?, accessTokenExpiresAt? (ISO) }.

async function mint(creds: StoredCredentials, sink?: ChannelLogSink): Promise<AuthorizeResult> {
  if (!creds.refreshToken) throw new ChannelAuthError("Connection has no stored credentials");
  const fresh = await tokenCm.refreshAccessToken(creds.refreshToken, sink);
  return {
    auth: fresh.accessToken,
    refreshed: {
      refreshToken: creds.refreshToken,
      accessToken: fresh.accessToken,
      accessTokenExpiresAt: fresh.accessTokenExpiresAt.toISOString(),
    },
  };
}

export const tokenCmProvider: ChannelProvider = {
  id: tokenCmInfo.id,
  displayName: tokenCmInfo.displayName,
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
    const tokens = await tokenCm.exchangeInviteCode(input.inviteCode, sink);
    return {
      refreshToken: tokens.refreshToken,
      ...(tokens.accessToken
        ? { accessToken: tokens.accessToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt.toISOString() }
        : {}),
    };
  },
  async authorize(creds, sink) {
    const expiresAt = creds.accessTokenExpiresAt ? new Date(creds.accessTokenExpiresAt) : null;
    if (creds.accessToken && !tokenCm.isAccessTokenStale(expiresAt)) return { auth: creds.accessToken };
    // Also what keeps the refresh token alive: using it resets TokenCM's 30-day idle clock.
    return mint(creds, sink);
  },
  checkCredentials: mint,
  credentialHealth: (lastRefreshedAt) => ({
    idleDays: tokenCm.REFRESH_TOKEN_IDLE_DAYS,
    expiresInDays: tokenCm.daysUntilRefreshTokenExpiry(lastRefreshedAt),
    needsKeepAlive: tokenCm.needsKeepAlive(lastRefreshedAt),
  }),
  toConnectionError: tokenCm.toConnectionError,

  buildAvailabilityPayload(plan) {
    const payload = buildCalendarPayload(plan);
    return { payload, roomTypeCount: payload.length, nightCount: countNights(payload) };
  },
  async push(payload, ctx) {
    await tokenCm.pushCalendar(ctx.auth, payload, ctx.sink);
    return { state: "CONFIRMED" };
  },
  isValidRateId: isValidPriceSlot,

  fetchRecentBookings: (since, ctx) => tokenCm.fetchBookings(ctx.auth, since, ctx.sink),
  extractBookings,
  parseBooking: parseTokenCmBooking,
  isCancelledStatus,
};
