import type { ChannelProvider, ProviderContext } from "@/lib/channels/provider";
import type { StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import { ChannelAuthError } from "@/lib/channels/core/errors";
import { extractBookings, fetchRecentBookings, isCancelledStatus, parseBooking, verifySignature, webhookPropertyId } from "./bookings";
import { call, obj, toConnectionError } from "./client";
import { zimmerStackInfo } from "./info";
import { buildPayload, checkPush, push, sendAhead } from "./push";

// Stored credentials: { apiKey }.

function keyOf(creds: StoredCredentials): string {
  if (!creds.apiKey) throw new ChannelAuthError("Connection has no stored credentials");
  return creds.apiKey;
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
const hotel = (ctx: ProviderContext) => ({ apiKey: ctx.auth, propertyId: ctx.externalPropertyId, sink: ctx.sink });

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
    goLive: true,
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

  async listProperties(creds, sink) {
    const data = await call({ apiKey: keyOf(creds), sink }, "GET", "/properties", "properties.read");
    return list(data.properties).map((p) => ({
      id: String(p.id),
      name: String(p.name),
      currency: typeof p.currency === "string" ? p.currency : null,
      sandbox: p.sandbox === true,
    }));
  },

  buildAvailabilityPayload: (plan) => ({
    payload: buildPayload(plan),
    roomTypeCount: plan.roomTypes.length,
    nightCount: plan.roomTypes.reduce((sum, rt) => sum + rt.nights.length, 0),
  }),
  push,
  checkPush,
  isValidRateId: (value) => /^[1-9]\d{0,9}$/.test(value),

  async fetchCatalog(ctx) {
    const data = await call(hotel(ctx), "GET", "/catalog", "catalog.read");
    return {
      currency: typeof data.currency === "string" ? data.currency : null,
      roomTypes: list(data.roomTypes).map((r) => ({ id: String(r.id), name: String(r.name) })),
      ratePlans: list(data.ratePlans).map((r) => ({ id: String(r.id), name: String(r.name), roomTypeId: String(r.roomTypeId) })),
    };
  },

  goLive: {
    async readiness(ctx) {
      const data = await call(hotel(ctx), "GET", "/readiness", "golive.check");
      return {
        live: data.live === true,
        ready: data.ready === true,
        checks: list(data.checks).map((c) => ({
          id: String(c.id),
          passed: c.passed === true,
          summary: String(c.summary ?? ""),
          action: typeof c.action === "string" ? c.action : null,
        })),
      };
    },
    sendAhead,
    async switchOn(ctx) {
      await call(hotel(ctx), "POST", "/go-live", "golive.switch");
    },
  },

  fetchRecentBookings,
  extractBookings,
  parseBooking,
  isCancelledStatus,
  verifySignature,
  webhookPropertyId,
};
