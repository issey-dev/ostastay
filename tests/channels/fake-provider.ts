import { createHmac, timingSafeEqual } from "crypto";
import type { ChannelAvailabilityPlan } from "@/lib/channels/sync";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import type { ChannelProvider } from "@/lib/channels/provider";
import { ChannelApiError, ChannelAuthError } from "@/lib/channels/core/errors";
import { redactErrorMessage, redactForLog, redactHeaders } from "@/lib/channels/redact";

// A deliberately awkward channel manager that exists only in tests: as unlike TokenCM as the
// interface allows (CHANNEL_PROVIDERS_PLAN.md, principle 5). If the engine works with both, the
// next real vendor will plug in. Two variants, since a vendor either takes pushes or reads us:
//   FAKEPUSH  API key, pushes confirmed later, rates per room type and per guest count
//   FAKEPULL  the same, but reads availability from us, room by room
// Both sign their webhooks, re-send bookings until confirmed, and include card details.

const BASE = "https://fake-cm.test";
const MAX_AGE_MS = 5 * 60 * 1000;
export const FAKE_PUSH = "FAKEPUSH";
export const FAKE_PULL = "FAKEPULL";

export type FakeCell = { room: string; unit?: string; date: string; left: number; closed: boolean; rates: Record<string, Record<number, number>> };

async function call(method: string, path: string, key: string, body: unknown, operation: string, sink?: ChannelLogSink) {
  const headers = { Authorization: `Bearer ${key}` };
  const res = await fetch(`${BASE}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = (await res.json().catch(() => null)) as { error?: string } | null;
  const error = res.ok ? null : redactErrorMessage(json?.error ?? `HTTP ${res.status}`);
  await sink?.({
    direction: operation === "booking.poll" ? "INBOUND" : "OUTBOUND", operation, endpoint: path, ok: res.ok, httpStatus: res.status,
    latencyMs: 0, requestSummary: redactHeaders(headers), responseSummary: redactForLog(json), errorMessage: error,
  });
  if (error) throw res.status === 401 ? new ChannelAuthError(error) : new ChannelApiError(error, res.status);
  return json as unknown;
}

function cells(plan: ChannelAvailabilityPlan): FakeCell[] {
  return plan.roomTypes.flatMap((rt) =>
    rt.units
      ? rt.units.flatMap((u) =>
          u.nights.map((n, i) => ({ room: rt.externalRoomId, unit: u.roomNumber, date: n.date, left: n.available ? 1 : 0, closed: n.closed, rates: rt.nights[i].occupancyPrices ?? {} }))
        )
      : rt.nights.map((n) => ({ room: rt.externalRoomId, date: n.date, left: n.available, closed: n.closed, rates: n.occupancyPrices ?? {} }))
  );
}

const localDay = (s: unknown) => {
  const m = typeof s === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const count = (v: unknown) => (typeof v === "number" ? v : null);

export function signFake(rawBody: string, secret: string, at = Date.now()): Headers {
  return new Headers({ "x-fake-time": String(at), "x-fake-signature": createHmac("sha256", secret).update(`${at}.${rawBody}`).digest("hex") });
}

export function makeFakeProvider(id: typeof FAKE_PUSH | typeof FAKE_PULL): ChannelProvider {
  const pull = id === FAKE_PULL;
  return {
    id,
    displayName: pull ? "Fake Pull" : "Fake Push",
    retired: false,
    rateIdLabel: "Rate ID",
    capabilities: {
      auth: "API_KEY",
      partnerAccount: true,
      pushConfirmation: "DEFERRED",
      rateMapping: "PER_PLAN_AND_ROOM_TYPE",
      restrictions: ["STOP_SELL"],
      catalog: false,
      goLive: false,
      webhookAuth: "SIGNATURE",
      directBookings: true,
      syncDirection: pull ? "PULL" : "PUSH",
      bookingAck: true,
      inventoryModel: pull ? "UNIT" : "ROOM_TYPE",
      pricingModel: "PER_OCCUPANCY",
      unpricedNights: "LEFT_AS_IS",
      sendsCardData: true,
    },

    async connect(input, sink) {
      await call("GET", "/me", input.apiKey, undefined, "auth.check", sink);
      return { apiKey: input.apiKey };
    },
    authorize: async (creds) => ({ auth: creds.apiKey }),
    async checkCredentials(creds, sink) {
      await call("GET", "/me", creds.apiKey, undefined, "auth.check", sink);
      return { auth: creds.apiKey };
    },
    async listProperties(creds, sink) {
      const res = obj(await call("GET", "/properties", creds.apiKey, undefined, "properties.read", sink));
      return (Array.isArray(res.list) ? res.list : []).map((p) => ({ id: String(obj(p).id), name: String(obj(p).name), currency: text(obj(p).cur), sandbox: false }));
    },
    credentialHealth: () => null,
    toConnectionError: (e) => (e instanceof Error ? e.message : "Unknown error"),

    buildAvailabilityPayload(plan) {
      const payload = cells(plan);
      return { payload, roomTypeCount: new Set(payload.map((c) => c.room)).size, nightCount: payload.length };
    },
    async push(payload, ctx) {
      const res = obj(await call("POST", `/properties/${ctx.externalPropertyId}/ari`, ctx.auth, payload, "ari.push", ctx.sink));
      return { state: "PENDING", ref: String(res.batch) };
    },
    async checkPush(ref, ctx) {
      const res = obj(await call("GET", `/batches/${ref}`, ctx.auth, undefined, "ari.check", ctx.sink));
      if (res.state === "done") return { state: "LANDED" };
      return res.state === "partly" ? { state: "PARTIAL", refused: String(res.why) } : { state: "PENDING" };
    },
    isValidRateId: (v) => /^r-\w+$/.test(v),

    fetchRecentBookings: (since, ctx) => call("GET", `/bookings?since=${since.toISOString()}`, ctx.auth, undefined, "booking.poll", ctx.sink),
    extractBookings(payload) {
      const list = obj(payload).reservations;
      return Array.isArray(list) ? list : [];
    },
    parseBooking(raw) {
      const b = obj(raw);
      const guest = obj(b.guest);
      const arrival = localDay(b.from);
      const departure = localDay(b.to);
      const ref = text(b.ref);
      return {
        externalBookingId: ref, externalRoomId: text(b.room), channelName: text(b.via), channelStatus: text(b.state),
        guestFirstName: text(guest.first), guestLastName: text(guest.last), guestEmail: text(guest.mail),
        arrival, departure, adults: count(b.adults), children: count(b.kids), totalAmount: count(b.total), currency: text(b.cur),
        kind: b.via === "website" ? "DIRECT" : "OTA", externalRatePlanId: text(b.rate), version: count(b.rev),
        problem: ref && arrival && departure ? null : "Could not fully read the booking",
      };
    },
    isCancelledStatus: (s) => s === "void",
    async acknowledgeBooking(raw, ctx) {
      const b = obj(raw);
      await call("POST", `/bookings/${b.ref}/ack`, ctx.auth, { rev: b.rev }, "booking.ack", ctx.sink);
    },

    verifySignature(headers, rawBody, secret) {
      const at = Number(headers.get("x-fake-time"));
      if (!(Math.abs(Date.now() - at) <= MAX_AGE_MS)) return false;
      const given = Buffer.from(headers.get("x-fake-signature") ?? "");
      const right = Buffer.from(signFake(rawBody, secret, at).get("x-fake-signature")!);
      return given.length === right.length && timingSafeEqual(given, right);
    },
    webhookPropertyId: (body) => text(obj(body).property),

    ...(pull
      ? {
          parseAriRequest(rawBody: string) {
            let b: Record<string, unknown>;
            try {
              b = obj(JSON.parse(rawBody));
            } catch {
              return null;
            }
            const externalPropertyId = text(b.property);
            const from = localDay(b.from);
            const to = localDay(b.to);
            return externalPropertyId && from && to ? { externalPropertyId, from, to } : null;
          },
          renderAriResponse: (plan: ChannelAvailabilityPlan) => ({ contentType: "application/json", body: JSON.stringify({ cells: cells(plan) }) }),
        }
      : {}),
  };
}
