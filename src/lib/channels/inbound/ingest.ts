import { prisma } from "@/lib/db";
import { perNightTypeAvailability } from "@/lib/availability";
import { roomBookingId, type ParsedBooking } from "@/lib/channels/core/types";
import { stripCardData } from "@/lib/channels/core/card-data";
import { reconcileConvertedBooking } from "@/lib/channels/inbound/reconcile";

// Records a booking received from the channel manager.
//
// Phase 1 (see .agents/docs/HUB_CHANNEL_MANAGER_PLAN.md): receive, normalise, detect
// problems, record. It does NOT create a Reservation — see the note on
// ChannelInboundBooking in schema.prisma for why that is a separate slice.
//
// Two properties matter more than anything else here:
//
//  1. IDEMPOTENCY. Webhook delivery is at-least-once and the poller deliberately re-reads
//     an overlapping window, so the same booking arrives repeatedly. Every arrival after
//     the first must update in place, never insert again — a duplicated OTA booking is a
//     duplicated guest.
//
//  2. OVERBOOK DETECTION. Per D-7 rule 4 an inbound booking is ACCEPTED even when it
//     exceeds availability — the channel manager already confirmed it to the guest, so
//     refusing is not genuinely available to us. But it must be flagged, so the desk finds
//     out days ahead rather than at the door.

export type IngestSource = "WEBHOOK" | "POLL";

export type IngestResult = {
  externalBookingId: string | null;
  /** STALE: an older revision than the one already stored, so it was ignored. */
  status: "CREATED" | "UPDATED" | "STALE" | "REJECTED";
  /**
   * True when this arrival changed what the property has left to sell: a new booking, or an
   * existing one whose status, dates or room type moved. False for the no-op re-reads the
   * poller makes on every sweep, so callers can publish immediately only when it matters
   * (and not spend the channel's rate-limit credits on unchanged bookings).
   */
  inventoryChanged: boolean;
  isOverbooking: boolean;
  problem?: string;
};

/**
 * Resolve which of OUR room types a channel room id refers to, via the mapping tables.
 *
 * Scoped through the connection, so a room id can only ever resolve to a property that
 * connection actually covers.
 */
async function resolveRoomType(connectionId: string, externalRoomId: string | null) {
  if (!externalRoomId) return null;
  const map = await prisma.channelRoomTypeMap.findFirst({
    where: { externalRoomId, link: { connectionId } },
    select: { roomTypeId: true, link: { select: { propertyId: true } } },
  });
  return map ? { roomTypeId: map.roomTypeId, propertyId: map.link.propertyId } : null;
}

/**
 * Would accepting this booking exceed what we actually have?
 *
 * Checks every night of the stay against the SAME availability calculation the rest of the
 * app uses. A booking that is already a reservation must not count against itself, nor must the
 * rooms its latest revision gave up: `ownReservationIds`.
 */
async function detectOverbooking(opts: {
  propertyId: string;
  roomTypeId: string;
  arrival: Date;
  departure: Date;
  ownReservationIds: string[];
}): Promise<{ isOverbooking: boolean; note: string | null }> {
  const nights = await perNightTypeAvailability({
    propertyId: opts.propertyId,
    roomTypeId: opts.roomTypeId,
    startDate: opts.arrival,
    endDate: opts.departure,
    excludeReservationIds: opts.ownReservationIds,
  });

  const full = nights.filter((n) => n.available <= 0);
  if (full.length === 0) return { isOverbooking: false, note: null };

  return {
    isOverbooking: true,
    note:
      full.length === nights.length
        ? `No rooms of this type are available for any night of this stay (${full.length} night(s))`
        : `No rooms of this type are available on ${full.map((n) => n.date).join(", ")}`,
  };
}

/** The reservations already made for this booking, and for rooms its latest revision no longer has. */
async function ownReservations(connectionId: string, parsed: ParsedBooking): Promise<string[]> {
  const { group } = parsed;
  const kept = group ? Array.from({ length: group.size }, (_, i) => roomBookingId(group.id, i)) : [];
  const rows = await prisma.channelInboundBooking.findMany({
    where: {
      connectionId,
      reservationId: { not: null },
      OR: [
        { externalBookingId: parsed.externalBookingId! },
        ...(group ? [{ externalBookingId: { startsWith: `${group.id}#`, notIn: kept } }] : []),
      ],
    },
    select: { reservationId: true },
  });
  return rows.map((r) => r.reservationId!);
}

/**
 * Record one raw booking. Never throws for bad data — an unparseable booking is stored with
 * its problem noted, because a payload we cannot read is exactly the one worth keeping.
 */
export async function ingestBooking(opts: {
  enterpriseId: string;
  connectionId: string;
  raw: unknown;
  source: IngestSource;
  /** The connected provider's own parser. */
  parse: (raw: unknown) => ParsedBooking;
  /** The connected provider's own cancellation words. */
  isCancelled: (status: string | null) => boolean;
}): Promise<IngestResult> {
  const { enterpriseId, connectionId, source, parse, isCancelled } = opts;
  // Card data is removed BEFORE anything else touches the payload, so neither the parsed
  // fields nor the stored raw body can ever carry it (DECISIONS.md, 2026-11-23). Only the
  // fact that a card was supplied survives, as cardSupplied.
  const { value: raw, cardSupplied } = stripCardData(opts.raw);
  const parsed: ParsedBooking = parse(raw);
  const rawPayload = safeStringify(raw);

  // Without a booking id there is no idempotency key, so storing it would risk duplicating
  // on the next delivery. Rejected — but the raw body is still recorded in the exchange log
  // by the caller, so nothing is actually lost.
  if (!parsed.externalBookingId) {
    return {
      externalBookingId: null,
      status: "REJECTED",
      inventoryChanged: false,
      isOverbooking: false,
      problem: parsed.problem ?? "No booking id",
    };
  }

  const mapping = await resolveRoomType(connectionId, parsed.externalRoomId);
  const problems: string[] = [];
  if (parsed.problem) problems.push(parsed.problem);
  if (!mapping && parsed.externalRoomId) {
    // A booking for a room we do not recognise. Kept rather than dropped: it is a real
    // booking a real guest holds, and the fix is a mapping change, not a lost reservation.
    problems.push(`Channel room "${parsed.externalRoomId}" is not mapped to a room type`);
  }

  // Only meaningful for a live booking we can actually place. A cancellation cannot
  // overbook anything, and an unmapped one cannot be checked.
  let overbooking = { isOverbooking: false, note: null as string | null };
  const cancelled = isCancelled(parsed.channelStatus);
  if (mapping && parsed.arrival && parsed.departure && !cancelled) {
    overbooking = await detectOverbooking({
      propertyId: mapping.propertyId,
      roomTypeId: mapping.roomTypeId,
      arrival: parsed.arrival,
      departure: parsed.departure,
      ownReservationIds: await ownReservations(connectionId, parsed),
    });
  }

  const data = {
    enterpriseId,
    connectionId,
    externalBookingId: parsed.externalBookingId,
    channelName: parsed.channelName,
    source,
    externalRoomId: parsed.externalRoomId,
    roomTypeId: mapping?.roomTypeId ?? null,
    propertyId: mapping?.propertyId ?? null,
    guestFirstName: parsed.guestFirstName,
    guestLastName: parsed.guestLastName,
    guestEmail: parsed.guestEmail,
    arrival: parsed.arrival,
    departure: parsed.departure,
    adults: parsed.adults,
    children: parsed.children,
    totalAmount: parsed.totalAmount,
    currency: parsed.currency,
    channelStatus: parsed.channelStatus,
    kind: parsed.kind ?? "OTA",
    externalRatePlanId: parsed.externalRatePlanId ?? null,
    externalVersion: parsed.version ?? null,
    problem: problems.length > 0 ? problems.join("; ") : null,
    isOverbooking: overbooking.isOverbooking,
    overbookingNote: overbooking.note,
    rawPayload,
    cardSupplied,
  };

  const existing = await prisma.channelInboundBooking.findUnique({
    where: { connectionId_externalBookingId: { connectionId, externalBookingId: parsed.externalBookingId } },
    select: {
      id: true, acknowledgedAt: true, channelStatus: true, arrival: true, departure: true, roomTypeId: true,
      adults: true, children: true, status: true, pendingAction: true,
    },
  });

  if (existing) {
    const updated = await prisma.channelInboundBooking.updateMany({
      // Deliveries can arrive out of order. Checked in the write itself, so two arriving
      // together cannot leave the older one on top.
      where: {
        id: existing.id,
        ...(data.externalVersion !== null
          ? { OR: [{ externalVersion: null }, { externalVersion: { lte: data.externalVersion } }] }
          : {}),
      },
      data: {
        ...data,
        // Sticky: once a delivery said a card was supplied, a later one without it does not
        // un-say it (the desk still has to collect that payment outside the PMS).
        ...(cardSupplied ? {} : { cardSupplied: undefined }),
        // A modification the desk has NOT yet seen must not stay acknowledged — clearing it
        // pulls the row back into view. Acknowledging is about a specific state of the
        // booking, not the booking forever.
        ...(overbooking.isOverbooking ? { acknowledgedAt: null, acknowledgedById: null } : {}),
      },
    });
    if (updated.count === 0) {
      return { externalBookingId: parsed.externalBookingId, status: "STALE", inventoryChanged: false, isOverbooking: false };
    }
    const droppedRooms = await cancelDroppedRooms({ connectionId, parsed, isCancelled });
    const inventoryChanged =
      droppedRooms ||
      existing.channelStatus !== data.channelStatus ||
      existing.roomTypeId !== data.roomTypeId ||
      existing.arrival?.getTime() !== data.arrival?.getTime() ||
      existing.departure?.getTime() !== data.departure?.getTime();

    // Already a reservation: a cancellation or change from the channel is applied or flagged
    // per the owner's rule (src/lib/channels/inbound/reconcile.ts). Only when something the
    // reservation cares about moved, or a flag may now be resolvable — not on every no-op
    // re-read the poller makes.
    if (
      existing.status === "CONVERTED" &&
      (inventoryChanged || existing.adults !== data.adults || existing.children !== data.children || existing.pendingAction)
    ) {
      await reconcileConvertedBooking(existing.id);
    }
    return {
      externalBookingId: parsed.externalBookingId,
      status: "UPDATED",
      inventoryChanged,
      isOverbooking: overbooking.isOverbooking,
      problem: data.problem ?? undefined,
    };
  }

  // A room that a newer revision already dropped, arriving late: storing it would hold a room
  // the guest gave up.
  if (parsed.group && parsed.externalBookingId !== parsed.group.id && data.externalVersion !== null) {
    const newer = await prisma.channelInboundBooking.count({
      where: { connectionId, externalBookingId: parsed.group.id, externalVersion: { gt: data.externalVersion } },
    });
    if (newer > 0) {
      return { externalBookingId: parsed.externalBookingId, status: "STALE", inventoryChanged: false, isOverbooking: false };
    }
  }

  await prisma.channelInboundBooking.create({ data });
  return {
    externalBookingId: parsed.externalBookingId,
    status: "CREATED",
    inventoryChanged: true,
    isOverbooking: overbooking.isOverbooking,
    problem: data.problem ?? undefined,
  };
}

/**
 * Rooms stored for this booking that its latest revision no longer has: mark each as cancelled at
 * the channel, which frees the room or, once it is a reservation, follows the owner's rule for
 * cancellations (reconcile.ts). Runs once per delivery, with the booking's first room.
 */
async function cancelDroppedRooms(opts: {
  connectionId: string;
  parsed: ParsedBooking;
  isCancelled: (status: string | null) => boolean;
}): Promise<boolean> {
  const { connectionId, parsed, isCancelled } = opts;
  const { group } = parsed;
  if (!group || parsed.externalBookingId !== group.id) return false;

  const kept = new Set(Array.from({ length: group.size }, (_, i) => roomBookingId(group.id, i)));
  const rooms = await prisma.channelInboundBooking.findMany({
    where: { connectionId, externalBookingId: { startsWith: `${group.id}#` } },
    select: { id: true, externalBookingId: true, channelStatus: true, status: true },
  });
  let changed = false;
  for (const room of rooms) {
    if (kept.has(room.externalBookingId) || isCancelled(room.channelStatus)) continue;
    await prisma.channelInboundBooking.update({
      where: { id: room.id },
      data: { channelStatus: group.cancelledStatus, externalVersion: parsed.version ?? undefined },
    });
    if (room.status === "CONVERTED") await reconcileConvertedBooking(room.id);
    changed = true;
  }
  return changed;
}

/** Ingest a batch, isolating failures so one bad booking cannot drop the rest. */
export async function ingestBookings(opts: {
  enterpriseId: string;
  connectionId: string;
  bookings: unknown[];
  source: IngestSource;
  parse: (raw: unknown) => ParsedBooking;
  isCancelled: (status: string | null) => boolean;
}): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  for (const raw of opts.bookings) {
    try {
      results.push(
        await ingestBooking({
          enterpriseId: opts.enterpriseId,
          connectionId: opts.connectionId,
          raw,
          source: opts.source,
          parse: opts.parse,
          isCancelled: opts.isCancelled,
        })
      );
    } catch (e) {
      console.error("inbound ingest failed", e);
      results.push({
        externalBookingId: null,
        status: "REJECTED",
        inventoryChanged: false,
        isOverbooking: false,
        problem: e instanceof Error ? e.message : "Unknown error",
      });
    }
  }
  return results;
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v) ?? "null";
  } catch {
    return '"<unserialisable payload>"';
  }
}
