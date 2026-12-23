import { prisma } from "@/lib/db";
import { ForbiddenError } from "@/lib/scope";
import { perNightTypeAvailability, formatLocalDay } from "@/lib/availability";
import { assignUnits } from "@/lib/channels/units";
import { resolveRatesForLink } from "@/lib/channels/rates";
import { getProvider } from "@/lib/channels/providers/registry";
import type { ProviderCapabilities } from "@/lib/channels/provider";

// The outbound half of the sync engine: what we would publish to the channel manager for a
// linked property, and why.
//
// This module COMPUTES and EXPLAINS; it does not push. The HTTP push lands next, on top of
// this. Separating them means the numbers can be reviewed against a real property — through
// the Hub's preview — before anything is ever sent to an OTA, which is the only cheap moment
// to catch a mapping mistake.
//
// Implements the owner's D-7 ruling (.agents/docs/DECISIONS.md, 2026-07-27):
//   1. Publish ACTUAL available inventory; never include overbooking allowance. Clamp to 0.
//   2. Overbooking stays manual-only at the desk — nothing here can create one.
//   3. Group-block held rooms are withheld until the block's cutoff, then released.
//   5. Stop-sale CLOSES the room type at the channel rather than merely pushing 0.

// Whether a group block's outstanding holds reduce what we publish.
//
// Deliberately BOTH live statuses, matching the booking overbook guard's default rather
// than the Property Availability grid (which shows DEFINITE only). A tentative block is
// still a real claim on rooms until its cutoff passes, and publishing those rooms would
// mean the block firming up produces exactly the channel-caused overbook rule 1 exists to
// prevent. The cost is deliberate under-selling while a block is tentative; the cutoff
// release is what bounds it.
const BLOCK_STATUSES_THAT_HOLD = ["TENTATIVE", "DEFINITE"];

export type ChannelNight = {
  date: string;
  /** Rooms we would publish. Always >= 0. Forced to 0 when closed. */
  available: number;
  /** True when a stop-sale applies — the room type must be CLOSED at the channel, not just zeroed. */
  closed: boolean;
  /**
   * Prices for this night, keyed by the CHANNEL's rate id.
   *
   * A rate id is ABSENT when that plan has no resolvable price for the night. Absent means
   * "we don't know", and it must never be pushed as 0 — zero is a real price that would put
   * rooms on sale for nothing. See src/lib/channels/rates.ts.
   */
  prices: Record<string, number>;
  /**
   * For PER_OCCUPANCY vendors only: rate id, then number of adults (1 up to the room type's
   * maximum), then the price the PMS would charge. As with `prices`, absent means unknown.
   */
  occupancyPrices?: Record<string, Record<number, number>>;
};

/** One physical room, for UNIT vendors, where every room is its own listing. */
export type ChannelUnitPlan = {
  roomId: string;
  roomNumber: string;
  /** Closed: a stop-sale, not merely taken. */
  nights: { date: string; available: boolean; closed: boolean }[];
};

export type ChannelRoomTypePlan = {
  roomTypeId: string;
  roomTypeName: string;
  roomTypeCode: string;
  externalRoomId: string;
  /** Every channel rate id mapped for this room type, priced or not. */
  rateIds: string[];
  nights: ChannelNight[];
  /** For UNIT vendors only. */
  units?: ChannelUnitPlan[];
};

export type ChannelAvailabilityPlan = {
  linkId: string;
  propertyId: string;
  propertyName: string;
  externalPropertyId: string;
  syncEnabled: boolean;
  /** Every price in the plan is in this currency. */
  currency: string;
  /** What this channel manager does with a night that has no price, for the preview. */
  unpricedNights: ProviderCapabilities["unpricedNights"];
  from: string;
  to: string;
  roomTypes: ChannelRoomTypePlan[];
  /**
   * Room types deliberately NOT published, with the reason — so a room type missing from a
   * channel is explainable without reading code.
   */
  excluded: { roomTypeId: string; roomTypeName: string; reason: string }[];
};

const DAY_MS = 86_400_000;

/**
 * Compute what would be published for one property link over [from, to).
 *
 * Excludes, with a stated reason for each:
 *  - PSEUDO room types. These are non-physical buckets (day-use, overbooking buffer) with
 *    no real rooms behind them — publishing one would sell rooms that do not exist. The
 *    booking overbook guard already skips them; the channel must too.
 *  - Inactive room types (not sellable).
 *  - Room types the operator has held back (shared = false).
 *  - Room types with no external id — unmapped inventory cannot be addressed at the channel.
 *    The Sharing screen's readiness gate normally prevents this combination, but a room type
 *    added AFTER sharing was enabled reaches exactly this state, so it must be handled here
 *    rather than assumed away.
 */
export async function computeChannelAvailability(opts: {
  enterpriseId: string;
  linkId: string;
  from: Date;
  to: Date;
}): Promise<ChannelAvailabilityPlan> {
  const { enterpriseId, linkId, from, to } = opts;

  const link = await prisma.channelPropertyLink.findUnique({
    where: { id: linkId },
    include: {
      connection: { select: { enterpriseId: true, provider: true } },
      property: { select: { id: true, name: true, defaultCurrency: true } },
      roomTypeMaps: true,
    },
  });
  if (!link || link.connection.enterpriseId !== enterpriseId) {
    throw new ForbiddenError("Link not found");
  }

  const roomTypes = await prisma.roomType.findMany({
    where: { propertyId: link.propertyId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, code: true, isActive: true, isPseudo: true, baseOccupancy: true, maxOccupancy: true },
  });

  const { pricingModel, inventoryModel, unpricedNights } = getProvider(link.connection.provider).capabilities;
  const mapByRoomTypeId = new Map(link.roomTypeMaps.map((m) => [m.roomTypeId, m]));

  // One query for every stop-sale in the window, rather than per room type per night.
  // A row with roomTypeId = null is a PROPERTY-WIDE stop-sale and closes every room type
  // for that date.
  const restrictions = await prisma.availabilityRestriction.findMany({
    where: { propertyId: link.propertyId, date: { gte: from, lt: to } },
    select: { roomTypeId: true, date: true },
  });
  const closedDates = new Set<string>();
  for (const r of restrictions) {
    closedDates.add(`${r.roomTypeId ?? "*"}|${formatLocalDay(r.date.getTime())}`);
  }
  const isClosed = (roomTypeId: string, date: string) =>
    closedDates.has(`*|${date}`) || closedDates.has(`${roomTypeId}|${date}`);

  // Which room types will actually be published — resolved first so rates are fetched in
  // one pass rather than per room type.
  const publishable = roomTypes.filter((rt) => {
    const map = mapByRoomTypeId.get(rt.id);
    return !rt.isPseudo && rt.isActive && !!map && map.shared;
  });
  const ratesByRoomType = await resolveRatesForLink({
    propertyId: link.propertyId,
    linkId: link.id,
    roomTypeIds: publishable.map((rt) => rt.id),
    from,
    to,
  });

  const pendingHolds = await pendingChannelHolds({
    propertyId: link.propertyId,
    roomTypeIds: publishable.map((rt) => rt.id),
    from,
    to,
  });

  const included: ChannelRoomTypePlan[] = [];
  const excluded: ChannelAvailabilityPlan["excluded"] = [];

  for (const rt of roomTypes) {
    if (rt.isPseudo) {
      excluded.push({ roomTypeId: rt.id, roomTypeName: rt.name, reason: "Pseudo room type — no physical rooms" });
      continue;
    }
    if (!rt.isActive) {
      excluded.push({ roomTypeId: rt.id, roomTypeName: rt.name, reason: "Room type is inactive" });
      continue;
    }
    const map = mapByRoomTypeId.get(rt.id);
    if (!map) {
      excluded.push({ roomTypeId: rt.id, roomTypeName: rt.name, reason: "Not mapped to a channel room" });
      continue;
    }
    if (!map.shared) {
      excluded.push({ roomTypeId: rt.id, roomTypeName: rt.name, reason: "Held back from sharing" });
      continue;
    }

    const nights = await perNightTypeAvailability({
      propertyId: link.propertyId,
      roomTypeId: rt.id,
      startDate: from,
      endDate: to,
      blockStatusIn: BLOCK_STATUSES_THAT_HOLD,
    });

    const channelNights = nights.map((n): ChannelNight => {
      const closed = isClosed(rt.id, n.date);

      // Only rate plans with a resolvable price for THIS night appear. An unpriced night
      // is omitted rather than zeroed — see rates.ts.
      const prices: Record<string, number> = {};
      const occupancyPrices: ChannelNight["occupancyPrices"] = pricingModel === "PER_OCCUPANCY" ? {} : undefined;
      for (const plan of ratesByRoomType.get(rt.id) ?? []) {
        const price = plan.prices[n.date];
        if (price == null) continue;
        prices[plan.externalRateId] = price;
        if (occupancyPrices) {
          const extra = plan.extraAdult[n.date] ?? 0;
          occupancyPrices[plan.externalRateId] = Object.fromEntries(
            Array.from({ length: rt.maxOccupancy }, (_, i) => i + 1).map((adults) => [
              adults,
              Math.round((price + Math.max(0, adults - rt.baseOccupancy) * extra) * 100) / 100,
            ])
          );
        }
      }

      // Channel bookings received but not yet converted into reservations still hold a
      // room — see pendingChannelHolds(). Clamped at 0, same as every other count here.
      const pending = pendingHolds.get(`${rt.id}|${n.date}`) ?? 0;
      const available = Math.max(0, n.available - pending);

      // Closed nights publish 0 AND carry the closed flag. Availability 0 alone is not
      // equivalent: several OTAs read it as "temporarily sold out" and keep the listing
      // live, whereas a closure removes it. Rule 5 of the D-7 ruling.
      return { date: n.date, available: closed ? 0 : available, closed, prices, ...(occupancyPrices ? { occupancyPrices } : {}) };
    });

    included.push({
      roomTypeId: rt.id,
      roomTypeName: rt.name,
      roomTypeCode: rt.code,
      externalRoomId: map.externalRoomId,
      rateIds: (ratesByRoomType.get(rt.id) ?? []).map((r) => r.externalRateId),
      nights: channelNights,
      ...(inventoryModel === "UNIT"
        ? { units: await assignUnits({ propertyId: link.propertyId, roomTypeId: rt.id, from, to, nights: channelNights }) }
        : {}),
    });
  }

  return {
    linkId: link.id,
    propertyId: link.property.id,
    propertyName: link.property.name,
    externalPropertyId: link.externalPropertyId,
    syncEnabled: link.syncEnabled,
    currency: link.property.defaultCurrency,
    unpricedNights,
    from: formatLocalDay(from.getTime()),
    to: formatLocalDay(to.getTime()),
    roomTypes: included,
    excluded,
  };
}

// Inbound statuses whose booking is real but not yet a Reservation. RECEIVED is waiting for
// conversion (or for a mapping/default to be fixed); FAILED hit an unexpected error during
// conversion. Neither is in the reservation tables, so perNightTypeAvailability() cannot see
// them — yet the guest holds a confirmed booking at the OTA.
const PENDING_INBOUND_STATUSES = ["RECEIVED", "FAILED"];

/**
 * Rooms held by channel bookings that have not become reservations yet, keyed
 * `${roomTypeId}|${YYYY-MM-DD}`.
 *
 * Why this exists: pushes are ABSOLUTE counts. Without it, a booking that arrived but is still
 * waiting for conversion is invisible to the next push, which then republishes the room it
 * already sold — a channel-caused double booking, exactly what D-7 rule 1 forbids.
 *
 * Deliberately here, in the CHANNEL calculation only, and not in perNightTypeAvailability():
 * that function also feeds the desk's availability, the Tape Chart and the booking guards, and
 * an unconverted row is not something staff can see or act on there. Scoped by property, not
 * by connection, so a booking from any connection on the property holds its room.
 *
 * Also held: the NEW dates / room type of a converted booking whose channel CHANGE is waiting
 * for the desk (pendingAction = "CHANGE", see src/lib/channels/inbound/reconcile.ts). Until the
 * desk applies it, the reservation still holds the OLD nights, while the channel has already sold
 * the new ones — publishing them open would oversell. Nights the reservation itself already
 * holds for the same room type are skipped, so the overlap is not counted twice.
 *
 * Cancellation is read from each booking's OWN provider, since status words differ per vendor.
 */
async function pendingChannelHolds(opts: {
  propertyId: string;
  roomTypeIds: string[];
  from: Date;
  to: Date;
}): Promise<Map<string, number>> {
  const holds = new Map<string, number>();
  if (opts.roomTypeIds.length === 0) return holds;

  const rows = await prisma.channelInboundBooking.findMany({
    where: {
      propertyId: opts.propertyId,
      roomTypeId: { in: opts.roomTypeIds },
      OR: [
        { status: { in: PENDING_INBOUND_STATUSES }, reservationId: null },
        { status: "CONVERTED", pendingAction: "CHANGE" },
      ],
      arrival: { not: null, lt: opts.to },
      departure: { not: null, gt: opts.from },
    },
    select: {
      roomTypeId: true,
      arrival: true,
      departure: true,
      channelStatus: true,
      connection: { select: { provider: true } },
      reservation: { select: { assignments: { select: { roomTypeId: true, startDate: true, endDate: true } } } },
    },
  });

  for (const r of rows) {
    if (!r.roomTypeId || !r.arrival || !r.departure) continue;
    if (getProvider(r.connection.provider).isCancelledStatus(r.channelStatus)) continue;
    // Nights the (pending-change) reservation already holds for this room type.
    const alreadyHeld = new Set<string>();
    for (const a of r.reservation?.assignments ?? []) {
      if (a.roomTypeId !== r.roomTypeId) continue;
      for (let n = a.startDate.getTime(); n < a.endDate.getTime(); n = nextLocalDay(n)) alreadyHeld.add(formatLocalDay(n));
    }
    // Half-open [arrival, departure): the departure night is not held.
    const end = r.departure.getTime();
    for (let night = r.arrival.getTime(); night < end; night = nextLocalDay(night)) {
      if (alreadyHeld.has(formatLocalDay(night))) continue;
      const key = `${r.roomTypeId}|${formatLocalDay(night)}`;
      holds.set(key, (holds.get(key) ?? 0) + 1);
    }
  }
  return holds;
}

/** Next local midnight. Calendar arithmetic, not +24h, so a DST day cannot skip or repeat a night. */
function nextLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/** Clamp a requested preview/push window to something sane. 366 (not 365) so a full year
 *  is never clipped short by falling on a leap year. */
export function resolveWindow(fromParam: string | null, days: number): { from: Date; to: Date } {
  const base = fromParam ? new Date(fromParam) : new Date();
  const start = Number.isNaN(base.getTime()) ? new Date() : base;
  const from = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const clampedDays = Math.min(Math.max(days, 1), 366);
  return { from, to: new Date(from.getTime() + clampedDays * DAY_MS) };
}
