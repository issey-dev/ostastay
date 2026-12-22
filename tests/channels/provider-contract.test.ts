import { describe, it, expect } from "vitest";
import { PROVIDERS, getProvider } from "@/lib/channels/providers/registry";
import type { Beds24RoomCalendar } from "@/lib/channels/providers/beds24/payload";
import { getProviderInfo } from "@/lib/channels/providers/info";
import { describeProviderContract, type ContractFixtures, type WireNight } from "./provider-contract";
import { FAKE_PULL, FAKE_PUSH, makeFakeProvider, signFake, type FakeCell } from "./fake-provider";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);

const beds24: ContractFixtures = {
  provider: getProvider("BEDS24"),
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
    (payload as Beds24RoomCalendar[]).flatMap((room) =>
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

const all = [beds24, fake(FAKE_PUSH), fake(FAKE_PULL)];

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
