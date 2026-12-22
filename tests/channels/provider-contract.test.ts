import { describe, it, expect } from "vitest";
import { PROVIDERS, getProvider } from "@/lib/channels/providers/registry";
import type { TokenCmRoomCalendar } from "./token-vendor/payload";
import { getProviderInfo } from "@/lib/channels/providers/info";
import { describeProviderContract, type ContractFixtures, type WireNight } from "./provider-contract";
import type { ZimmerStackPayload } from "@/lib/channels/providers/zimmerstack/push";
import { signStandardWebhook } from "../helpers/standard-webhook";
import "./token-vendor/register";
import { FAKE_PULL, FAKE_PUSH, makeFakeProvider, signFake, type FakeCell } from "./fake-provider";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);

const tokenCm: ContractFixtures = {
  provider: getProvider("TOKENCM"),
  setup: { inviteCode: "invite-code-abcdefghijklmnop" },
  secrets: ["refresh-token-abcdefghijklmnop", "access-token-abcdefghijklmnop"],
  respond: (url) =>
    url.includes("/authentication/")
      ? { refreshToken: "refresh-token-abcdefghijklmnop", token: "access-token-abcdefghijklmnop", expiresIn: 86400 }
      : { success: true, data: [] },
  failure: (error) => ({ error }),
  roomIds: ["1001", "1002"],
  rateId: "2",
  badRateIds: ["0", "17", "1.5", "BAR"],
  readPayload: (payload) =>
    (payload as TokenCmRoomCalendar[]).flatMap((room) =>
      room.calendar.flatMap((range) => {
        const out: WireNight[] = [];
        for (let t = Date.parse(`${range.from}T12:00:00Z`); t <= Date.parse(`${range.to}T12:00:00Z`); t += 86_400_000) {
          out.push({
            externalRoomId: String(room.roomId),
            date: new Date(t).toISOString().slice(0, 10),
            available: range.numAvail,
            closed: range.override === "blackout",
            prices: Object.entries(range).filter(([k]) => /^price\d+$/.test(k)).map(([, v]) => v as number),
          });
        }
        return out;
      })
    ),
  booking: {
    raw: {
      id: 555, roomId: 1001, status: "confirmed", arrival: "2027-03-01", departure: "2027-03-04", numAdult: 2, numChild: 1,
      firstName: "Aisha", lastName: "Rahman", email: "a@example.com", price: 360, referer: "Booking.com",
    },
    parsed: {
      externalBookingId: "555", externalRoomId: "1001", channelName: "Booking.com", channelStatus: "confirmed",
      guestFirstName: "Aisha", guestLastName: "Rahman", guestEmail: "a@example.com",
      arrival: day(2027, 3, 1), departure: day(2027, 3, 4), adults: 2, children: 1, totalAmount: 360,
    },
  },
  envelope: (data) => ({ success: true, data }),
  cancelledWords: ["cancelled", "Cancelled", "black"],
  liveWords: ["confirmed", "new", "request"],
  withCard: (raw, number, cvc) => ({ ...raw, stripeToken: `tok_${cvc}`, comments: `Card ${number}` }),
};

const fake = (id: typeof FAKE_PUSH | typeof FAKE_PULL): ContractFixtures => ({
  provider: makeFakeProvider(id),
  setup: { apiKey: "fake-api-key-abcdefghijklmnop" },
  secrets: ["fake-api-key-abcdefghijklmnop"],
  respond: (url) => (url.includes("/bookings?") ? { reservations: [] } : { batch: "b1", state: "done" }),
  failure: (error) => ({ error }),
  roomIds: ["deluxe", "suite"],
  rateId: "r-bar",
  badRateIds: ["bar", "r-"],
  readPayload: (payload) =>
    (payload as FakeCell[]).map((c) => ({
      externalRoomId: c.room, date: c.date, available: c.left, closed: c.closed, prices: Object.values(c.rates).flatMap((r) => Object.values(r)),
    })),
  booking: {
    raw: {
      ref: "F-1", rev: 4, room: "deluxe", rate: "r-bar", via: "website", state: "ok", from: "2027-03-01", to: "2027-03-04", adults: 2, kids: 0,
      total: 300, cur: "USD", guest: { first: "Ali", last: "Naseer", mail: "ali@example.com" },
    },
    parsed: {
      externalBookingId: "F-1", externalRoomId: "deluxe", externalRatePlanId: "r-bar", version: 4, kind: "DIRECT", channelStatus: "ok",
      guestLastName: "Naseer", arrival: day(2027, 3, 1), departure: day(2027, 3, 4), adults: 2, children: 0, totalAmount: 300, currency: "USD",
    },
  },
  envelope: (reservations) => ({ reservations }),
  cancelledWords: ["void"],
  liveWords: ["ok"],
  withCard: (raw, number, cvc) => ({ ...raw, payment: { card: { number, cvc } } }),
  sign: signFake,
  signedBody: { rawBody: '{"property":"P-9","reservations":[]}', propertyId: "P-9" },
});

// Their own samples, from the Connect API reference.
const zimmerStackBooking = {
  id: 100001, reference: "TEST-ZS-8K3Q2M", version: 1, status: "CONFIRMED", stayStatus: "UPCOMING",
  channel: { otaName: "MakeMyTrip", otaReservationCode: "TEST-ZS-8K3Q2M", source: "CHANNEL_MANAGER", sourceGroup: "INDIRECT" },
  stay: { checkIn: "2026-12-24", checkOut: "2026-12-26", nights: 2, dayUse: false },
  guest: { fullName: "Asha Verma", firstName: "Asha", lastName: "Verma", phone: "+919876500000", email: "asha.verma@example.com", country: "IN", language: "en" },
  occupancy: { adults: 2, children: 0 },
  rooms: [{ roomTypeId: 412, ratePlanId: 901, roomTypeName: "Deluxe Garden Room", mealPlan: "CP", adults: 2, children: 0, checkIn: "2026-12-24", checkOut: "2026-12-26", nights: 2, dayUse: false, ratePerNight: 2700, amount: 5400, status: "UPCOMING" }],
  amounts: { currency: "INR", total: 5400, paid: 0, balanceDue: 5400, paymentCollect: "property" },
  finance: null, cancellation: null,
};
const eachDay = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

const zimmerStack: ContractFixtures = {
  provider: getProvider("ZIMMERSTACK"),
  setup: { apiKey: "zsk_test_abcdefghijklmnopqrstuvwxyz" },
  secrets: ["zsk_test_abcdefghijklmnopqrstuvwxyz"],
  respond: (url) => ({ statuscode: 200, message: "OK", data: url.includes("-bookings") ? { items: [], more: false } : url.includes("/batches/") ? { status: "landed" } : { batchId: "b1", rejected: [], roomTypes: [], ratePlans: [] } }),
  failure: (message) => ({ statuscode: 400, message, data: {} }),
  pushBody: { availability: [{ roomTypeId: 412, dateFrom: "2027-03-01", dateTo: "2027-03-01", available: 1 }], restrictions: [], rates: [] },
  pushRef: JSON.stringify({ batches: ["b1"], refused: [] }),
  roomIds: ["412", "413"],
  rateId: "901",
  badRateIds: ["0", "BAR", "9.5", "-1"],
  readPayload: (payload) => {
    const p = payload as ZimmerStackPayload;
    const covering = <T extends { dateFrom: string; dateTo: string }>(list: T[], date: string) => list.filter((u) => u.dateFrom <= date && date <= u.dateTo);
    return p.availability.flatMap((u) =>
      eachDay(u.dateFrom, u.dateTo).map((date) => ({
        externalRoomId: String(u.roomTypeId), date, available: u.available,
        closed: covering(p.restrictions, date).some((r) => r.stopSell),
        prices: covering(p.rates, date).map((r) => Number(r.rate)),
      }))
    );
  },
  booking: {
    raw: zimmerStackBooking,
    parsed: {
      externalBookingId: "100001", externalRoomId: "412", externalRatePlanId: "901", version: 1, kind: "OTA", channelName: "MakeMyTrip",
      channelStatus: "CONFIRMED", guestFirstName: "Asha", guestLastName: "Verma", guestEmail: "asha.verma@example.com",
      arrival: day(2026, 12, 24), departure: day(2026, 12, 26), adults: 2, children: 0, totalAmount: 5400, currency: "INR",
    },
  },
  envelope: (items) => ({ items }),
  cancelledWords: ["CANCELLED"],
  liveWords: ["CONFIRMED", "NOSHOW"],
  sign: (rawBody, secret, at) => signStandardWebhook(rawBody, secret, at),
  signedBody: { rawBody: '{"type":"zimmerstack.ping","property":{"id":61}}', propertyId: "61" },
};

const all = [tokenCm, zimmerStack, fake(FAKE_PUSH), fake(FAKE_PULL)];

describe("provider contract coverage", () => {
  it("every registered channel manager runs the contract, and asks the operator for something", () => {
    const covered = all.map((f) => f.provider.id);
    for (const p of PROVIDERS) {
      expect(covered).toContain(p.id);
      const info = getProviderInfo(p.id);
      expect(info.displayName).toBe(p.displayName);
      const used = Object.keys(all.find((f) => f.provider.id === p.id)!.setup);
      expect(info.setupFields.map((s) => s.key).sort()).toEqual(used.sort());
    }
  });
});

for (const f of all) describeProviderContract(f);
