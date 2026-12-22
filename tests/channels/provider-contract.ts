import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/db";
import { ingestBooking } from "@/lib/channels/inbound/ingest";
import type { ChannelCallLog, ParsedBooking } from "@/lib/channels/core/types";
import type { ChannelProvider } from "@/lib/channels/provider";
import type { ChannelAvailabilityPlan, ChannelNight } from "@/lib/channels/sync";
import { connectProperty, makeChannelProperty } from "../helpers/channel";

// What EVERY channel manager's provider must do. A new vendor adds its fixtures to
// provider-contract.test.ts and must pass before it is registered.

/** One night of one room, read back out of a vendor's own wire format. */
export type WireNight = { externalRoomId: string; date: string; available: number; closed: boolean; prices: number[] };

export type ContractFixtures = {
  provider: ChannelProvider;
  /** What the operator types to connect. */
  setup: Record<string, string>;
  /** Every secret in `setup` or in the answers from `respond`. Must be 20+ characters. */
  secrets: string[];
  /** The vendor's successful answer to one call. */
  respond: (url: string) => unknown;
  /** A body push() accepts and a reference checkPush() accepts, when not just anything will do. */
  pushBody?: unknown;
  pushRef?: string;
  /** The vendor's failure body, quoting `message`. */
  failure: (message: string) => unknown;
  /** Two ids the vendor would accept for rooms. */
  roomIds: [string, string];
  rateId: string;
  badRateIds: string[];
  /** Decode the vendor's payload into every night it covers. */
  readPayload: (payload: unknown) => WireNight[];
  booking: { raw: Record<string, unknown>; parsed: Partial<ParsedBooking> };
  /** Wrap raw bookings the way the vendor's webhook and poll deliver them. */
  envelope: (bookings: unknown[]) => unknown;
  cancelledWords: string[];
  liveWords: string[];
  /** Add card details to a raw booking where this vendor would put them. */
  withCard?: (raw: Record<string, unknown>, cardNumber: string, cvc: string) => unknown;
  /** SIGNATURE vendors. */
  sign?: (rawBody: string, secret: string, at?: number) => Headers;
  signedBody?: { rawBody: string; propertyId: string };
};

const CARD = "4111111111111111";
const CVC = "987";

function night(date: string, available: number, closed: boolean, price: number | null, rateId: string, perGuest: boolean): ChannelNight {
  const prices = price === null ? {} : { [rateId]: price };
  return { date, available, closed, prices, ...(perGuest ? { occupancyPrices: price === null ? {} : { [rateId]: { 1: price, 2: price } } } : {}) };
}

export function describeProviderContract(f: ContractFixtures) {
  const { provider } = f;
  const caps = provider.capabilities;

  describe(`provider contract: ${provider.id}`, () => {
    afterEach(() => vi.unstubAllGlobals());
    const answer = (body: unknown, status = 200) =>
      vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
        ok: status < 400, status, headers: new Headers(), json: async () => (typeof body === "function" ? body(String(url)) : body),
      }) as unknown as Response));

    it("implements everything its capabilities promise", () => {
      expect(provider.retired).toBe(false);
      expect(provider.displayName).not.toBe("");
      if (caps.pushConfirmation === "DEFERRED") expect(provider.checkPush).toBeTypeOf("function");
      if (caps.bookingAck) expect(provider.acknowledgeBooking).toBeTypeOf("function");
      if (caps.webhookAuth === "SIGNATURE") {
        expect(provider.verifySignature).toBeTypeOf("function");
        expect(provider.webhookPropertyId).toBeTypeOf("function");
      }
      if (caps.partnerAccount) expect(provider.listProperties).toBeTypeOf("function");
      if (caps.goLive) expect(provider.goLive).toBeTypeOf("object");
      if (caps.catalog) expect(provider.fetchCatalog).toBeTypeOf("function");
      if (caps.syncDirection === "PULL") {
        expect(provider.parseAriRequest).toBeTypeOf("function");
        expect(provider.renderAriResponse).toBeTypeOf("function");
        expect(provider.verifySignature).toBeTypeOf("function");
      }
      if (caps.sendsCardData) expect(f.withCard).toBeTypeOf("function");
      expect(caps.auth === "REFRESH_TOKEN" ? provider.credentialHealth(null) : true).toBeTruthy();
    });

    it("sends each night's real count, closes closed nights, and never sends an unknown price", () => {
      const nights = [
        night("2027-03-01", 3, false, 120.5, f.rateId, caps.pricingModel === "PER_OCCUPANCY"),
        night("2027-03-02", 0, true, 120.5, f.rateId, caps.pricingModel === "PER_OCCUPANCY"),
        night("2027-03-03", 1, false, null, f.rateId, caps.pricingModel === "PER_OCCUPANCY"),
        night("2027-03-04", 1, false, null, f.rateId, caps.pricingModel === "PER_OCCUPANCY"),
      ];
      const type = (externalRoomId: string, name: string) => ({ roomTypeId: name, roomTypeName: name, roomTypeCode: name, externalRoomId, rateIds: [f.rateId], nights });
      const plan: ChannelAvailabilityPlan = {
        linkId: "l", propertyId: "p", propertyName: "P", externalPropertyId: "1", syncEnabled: true, currency: "USD", unpricedNights: caps.unpricedNights, from: "2027-03-01", to: "2027-03-05",
        roomTypes: f.roomIds.map((id, i) => type(id, `T${i}`)),
        excluded: [{ roomTypeId: "held-back-type", roomTypeName: "Held back", reason: "Held back from sharing" }],
      };
      const built = provider.buildAvailabilityPayload(plan);
      expect(built.roomTypeCount).toBe(2);
      expect(built.nightCount).toBe(8);

      const wire = f.readPayload(built.payload);
      // Exactly the nights asked for: the last is not a night too many, and nothing is repeated.
      expect(wire.map((n) => `${n.externalRoomId}|${n.date}`).sort()).toEqual(
        f.roomIds.flatMap((r) => nights.map((n) => `${r}|${n.date}`)).sort()
      );
      for (const n of wire) {
        const want = nights.find((x) => x.date === n.date)!;
        expect(n).toMatchObject({ available: want.available, closed: want.closed || (caps.unpricedNights === "CLOSED" && Object.keys(want.prices).length === 0) });
        expect([...new Set(n.prices)]).toEqual(Object.values(want.prices));
      }
      // Our own ids and held-back rooms stay here.
      expect(JSON.stringify(built.payload)).not.toMatch(/held-back|Held back/i);
    });

    it("accepts its own rate ids and refuses nonsense", () => {
      expect(provider.isValidRateId(f.rateId)).toBe(true);
      for (const bad of ["", ...f.badRateIds]) expect(provider.isValidRateId(bad)).toBe(false);
    });

    it("reads its own bookings, and survives anything else", () => {
      const raws = provider.extractBookings(f.envelope([f.booking.raw, f.booking.raw]));
      expect(raws).toHaveLength(2);
      expect(provider.parseBooking(raws[0])).toMatchObject({ ...f.booking.parsed, problem: null });
      for (const junk of [null, undefined, "x", 7, [], {}, { data: null }]) {
        expect(Array.isArray(provider.extractBookings(junk))).toBe(true);
        const parsed = provider.parseBooking(junk);
        expect(parsed.externalBookingId).toBeNull();
        expect(parsed.problem).toBeTruthy();
        expect(provider.webhookPropertyId?.(junk) ?? null).toBeNull();
        expect(provider.parseAriRequest?.(JSON.stringify(junk) ?? "") ?? null).toBeNull();
      }
      expect(provider.parseAriRequest?.("not json") ?? null).toBeNull();
    });

    it("tells a cancelled booking from a live one", () => {
      for (const w of f.cancelledWords) expect(provider.isCancelledStatus(w), w).toBe(true);
      for (const w of [...f.liveWords, null]) expect(provider.isCancelledStatus(w), String(w)).toBe(false);
    });

    it("never puts a credential in the log or in an error", async () => {
      const log: ChannelCallLog[] = [];
      const sink = (e: ChannelCallLog) => void log.push(e);
      const errors: string[] = [];
      const callEverything = async () => {
        const attempt = async (fn: () => Promise<unknown>) => {
          await fn().catch((e) => errors.push(provider.toConnectionError(e), String(e)));
        };
        const stored = Object.fromEntries(f.secrets.map((s) => ["refreshToken", s]).concat(Object.entries(f.setup)));
        const ctx = { connectionId: "c", externalPropertyId: "1", auth: f.secrets[0], sink };
        await attempt(() => provider.connect(f.setup, sink));
        await attempt(() => provider.checkCredentials(stored, sink));
        await attempt(() => provider.push(f.pushBody ?? [], ctx));
        await attempt(() => provider.fetchRecentBookings(new Date(), ctx));
        if (provider.checkPush) await attempt(() => provider.checkPush!(f.pushRef ?? "ref", ctx));
        if (provider.fetchCatalog) await attempt(() => provider.fetchCatalog!(ctx));
        if (provider.acknowledgeBooking) await attempt(() => provider.acknowledgeBooking!(f.booking.raw, ctx));
      };

      answer(f.respond);
      await callEverything();
      expect(errors).toEqual([]);
      const calls = log.length;
      expect(calls).toBeGreaterThan(0);

      // A vendor that quotes the rejected credential back.
      for (const status of [400, 401]) {
        for (const secret of f.secrets) {
          answer(f.failure(`Token ${secret} is not valid`), status);
          await callEverything();
        }
      }
      expect(log.length).toBeGreaterThan(calls);
      expect(errors.length).toBeGreaterThan(0);
      for (const secret of [...f.secrets, ...Object.values(f.setup)]) {
        expect(JSON.stringify(log)).not.toContain(secret);
        expect(errors.join("\n")).not.toContain(secret);
      }
    });

    if (f.sign && f.signedBody) {
      it("accepts only an untouched, recent request signed with the right secret", () => {
        const { rawBody, propertyId } = f.signedBody!;
        const ok = (headers: Headers, body = rawBody, secret = "right-secret") => provider.verifySignature!(headers, body, secret);
        expect(provider.webhookPropertyId!(JSON.parse(rawBody))).toBe(propertyId);
        const signed = f.sign!(rawBody, "right-secret");
        expect(ok(signed)).toBe(true);
        expect(ok(signed, `${rawBody} `)).toBe(false);
        expect(ok(signed, rawBody, "other-secret")).toBe(false);
        expect(ok(new Headers())).toBe(false);
        for (const hours of [-1, 1]) expect(ok(f.sign!(rawBody, "right-secret", Date.now() + hours * 3_600_000))).toBe(false);
      });
    }

    if (f.withCard) {
      let enterpriseId: string;
      beforeAll(async () => {
        const slug = `contract-${randomBytes(4).toString("hex")}`;
        enterpriseId = (await prisma.enterprise.create({ data: { name: "Contract", slug } })).id;
      });

      it("never lets card details reach a stored booking", async () => {
        const property = await makeChannelProperty(enterpriseId);
        const { connection } = await connectProperty(property.id, { connection: { provider: provider.id } });
        await ingestBooking({
          enterpriseId, connectionId: connection.id, raw: f.withCard!(f.booking.raw, CARD, CVC), source: "WEBHOOK",
          parse: provider.parseBooking, isCancelled: provider.isCancelledStatus,
        });
        const row = await prisma.channelInboundBooking.findFirstOrThrow({ where: { connectionId: connection.id } });
        expect(row.cardSupplied).toBe(true);
        expect(JSON.stringify(row)).not.toContain(CARD);
        expect(row.rawPayload).not.toContain(CVC);
      });
    }
  });
}
