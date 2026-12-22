import type { ChannelProvider } from "@/lib/channels/provider";
import type { StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import { ChannelAuthError } from "@/lib/channels/core/errors";
import { extractBookings, fetchRecentBookings, isCancelledStatus, parseBooking, verifySignature, webhookPropertyId } from "./bookings";
import { call, obj, toConnectionError } from "./client";
import { zimmerStackInfo } from "./info";
import { buildPayload, checkPush, push } from "./push";

// Stored credentials: { apiKey }.

function keyOf(creds: StoredCredentials): string {
  if (!creds.apiKey) throw new ChannelAuthError("Connection has no stored credentials");
  return creds.apiKey;
}

async function check(creds: StoredCredentials, sink?: ChannelLogSink) {
  const apiKey = keyOf(creds);
  await call({ apiKey, sink }, "GET", "/properties", "auth.check");
  return { auth: apiKey };
}

export const zimmerStackProvider: ChannelProvider = {
  id: zimmerStackInfo.id,
  displayName: zimmerStackInfo.displayName,
  retired: false,
  rateIdLabel: "Rate plan ID",
  capabilities: {
    auth: "API_KEY",
    partnerAccount: true,
    pushConfirmation: "DEFERRED",
    rateMapping: "PER_PLAN_AND_ROOM_TYPE",
    restrictions: ["STOP_SELL"],
    catalog: true,
    webhookAuth: "SIGNATURE",
    directBookings: true,
    syncDirection: "PUSH",
    bookingAck: false,
    inventoryModel: "ROOM_TYPE",
    pricingModel: "PER_ROOM",
    unpricedNights: "CLOSED",
    sendsCardData: false,
  },

  async connect(input, sink) {
    await check(input, sink);
    return { apiKey: input.apiKey };
  },
  authorize: async (creds) => ({ auth: keyOf(creds) }),
  checkCredentials: check,
  credentialHealth: () => null,
  toConnectionError,

  buildAvailabilityPayload: (plan) => ({
    payload: buildPayload(plan),
    roomTypeCount: plan.roomTypes.length,
    nightCount: plan.roomTypes.reduce((sum, rt) => sum + rt.nights.length, 0),
  }),
  push,
  checkPush,
  isValidRateId: (value) => /^[1-9]\d{0,9}$/.test(value),

  async fetchCatalog(ctx) {
    const data = await call({ apiKey: ctx.auth, propertyId: ctx.externalPropertyId, sink: ctx.sink }, "GET", "/catalog", "catalog.read");
    const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
    return {
      currency: typeof data.currency === "string" ? data.currency : null,
      roomTypes: list(data.roomTypes).map((r) => ({ id: String(r.id), name: String(r.name) })),
      ratePlans: list(data.ratePlans).map((r) => ({ id: String(r.id), name: String(r.name), roomTypeId: String(r.roomTypeId) })),
    };
  },

  fetchRecentBookings,
  extractBookings,
  parseBooking,
  isCancelledStatus,
  verifySignature,
  webhookPropertyId,
};
