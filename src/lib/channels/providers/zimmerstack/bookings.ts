import { createHmac, timingSafeEqual } from "crypto";
import { roomBookingId, type ParsedBooking } from "@/lib/channels/core/types";
import type { ProviderContext } from "@/lib/channels/provider";
import { call, obj } from "./client";

// One booking object, whether it comes by webhook or from a list, and whether the guest booked on
// an OTA (channel.booking.*, GET /channel-bookings) or on the hotel's own website
// (direct.booking.*, GET /direct-bookings).

const CANCELLED = "CANCELLED";
const PAGE_SIZE = 50;
/** Far beyond any real window; stops a cursor that never ends. */
const MAX_PAGES = 200;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const idText = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : text(v));
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Local midnight, not `new Date(text)`, which reads a bare date as UTC and can move the stay a day. */
function day(v: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(v) ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Every booking changed since then, from both lists. A list that cannot be read fails the poll:
 *  half an answer would look like "no website bookings". */
export async function fetchRecentBookings(since: Date, ctx: ProviderContext): Promise<unknown> {
  const items: unknown[] = [];
  for (const path of ["/channel-bookings", "/direct-bookings"]) {
    let query = `since=${encodeURIComponent(since.toISOString())}`;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await call({ apiKey: ctx.auth, propertyId: ctx.externalPropertyId, sink: ctx.sink }, "GET", `${path}?${query}&limit=${PAGE_SIZE}`, "booking.poll");
      items.push(...(Array.isArray(data.items) ? data.items : []));
      if (data.more !== true || typeof data.nextCursor !== "string") break;
      query = `cursor=${encodeURIComponent(data.nextCursor)}`;
    }
  }
  return { items };
}

/** One entry per ROOM of each booking: { ...booking, room, roomIndex, roomCount }. */
export function extractBookings(payload: unknown): unknown[] {
  const body = obj(payload);
  let bookings: unknown[] = [];
  if (Array.isArray(body.items)) bookings = body.items;
  // Real events carry the hotel's sequence. The portal's "Test" button sends a made-up booking
  // without one, which must not take a room.
  else if (/^(channel|direct)\.booking\./.test(String(body.type)) && typeof body.sequence === "number") {
    bookings = [obj(body.data).booking];
  }

  return bookings.flatMap((b) => {
    const booking = obj(b);
    // In a fixed order, so a room keeps its id when they list the same rooms differently.
    const key = (r: unknown) => `${obj(r).roomTypeId}|${obj(r).checkIn}|${obj(r).checkOut}|${obj(r).ratePlanId}`;
    const rooms = (Array.isArray(booking.rooms) ? [...booking.rooms] : []).sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
    if (rooms.length === 0) return [{ ...booking, room: null, roomIndex: 0, roomCount: 1 }];
    return rooms.map((room, roomIndex) => ({ ...booking, room, roomIndex, roomCount: rooms.length }));
  });
}

export function parseBooking(raw: unknown): ParsedBooking {
  const b = obj(raw);
  const room = obj(b.room);
  const stay = obj(b.stay);
  const guest = obj(b.guest);
  const amounts = obj(b.amounts);
  const occupancy = obj(b.occupancy);
  const channel = obj(b.channel);

  const id = idText(b.id);
  const index = count(b.roomIndex) ?? 0;
  const size = count(b.roomCount) ?? 1;
  const status = b.status === CANCELLED || room.status === CANCELLED ? CANCELLED : text(b.status);
  const arrival = day(room.checkIn) ?? day(stay.checkIn);
  const departure = day(room.checkOut) ?? day(stay.checkOut);

  let problem: string | null = null;
  if (!id) problem = "No booking id";
  else if (status !== CANCELLED) {
    if (!arrival || !departure) problem = "Could not read the stay dates";
    else if (departure <= arrival) problem = "Day-use booking: enter it by hand";
    else if (!idText(room.roomTypeId)) problem = "The booking names no room type";
  }

  return {
    externalBookingId: id ? roomBookingId(id, index) : null,
    externalRoomId: idText(room.roomTypeId),
    externalRatePlanId: idText(room.ratePlanId),
    channelName: text(channel.otaName),
    channelStatus: status,
    guestFirstName: text(guest.firstName) ?? (text(guest.lastName) ? null : text(guest.fullName)),
    guestLastName: text(guest.lastName),
    guestEmail: text(guest.email),
    arrival,
    departure,
    adults: count(room.adults) ?? count(occupancy.adults),
    children: count(room.children) ?? count(occupancy.children),
    // With several rooms each carries its own share, so the reservations add up to the booking.
    totalAmount: size > 1 ? count(room.amount) : (count(amounts.total) ?? count(room.amount)),
    currency: text(amounts.receivedCurrency) ?? text(amounts.currency),
    kind: channel.sourceGroup === "DIRECT" ? "DIRECT" : "OTA",
    version: count(b.version),
    ...(id ? { group: { id, size, cancelledStatus: CANCELLED } } : {}),
    problem,
  };
}

export const isCancelledStatus = (status: string | null) => status === CANCELLED;

/** Standard Webhooks: base64 HMAC-SHA256 over `id.timestamp.body`, at most five minutes old. */
export function verifySignature(headers: Headers, rawBody: string, secret: string): boolean {
  const id = headers.get("webhook-id");
  const at = headers.get("webhook-timestamp");
  if (!id || !at || !(Math.abs(Date.now() / 1000 - Number(at)) <= 300)) return false;
  const expected = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${at}.${rawBody}`).digest();
  // Several while a secret is being changed: "v1,<signature> v1,<signature>".
  return (headers.get("webhook-signature") ?? "").split(" ").some((part) => {
    const [version, value] = part.split(",");
    const given = Buffer.from(value ?? "", "base64");
    return version === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export const webhookPropertyId = (body: unknown) => idText(obj(obj(body).property).id);
