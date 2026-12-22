import { prisma } from "@/lib/db";
import { dayStartMs, formatLocalDay, INVENTORY_HOLDING_STATUSES, UNSELLABLE_ROOM_STATUSES } from "@/lib/availability";
import type { ChannelNight, ChannelUnitPlan } from "@/lib/channels/sync";

/**
 * Turn a room type's nightly counts into "is this particular room open", for vendors that list
 * every room separately.
 *
 * A room is open when nothing holds it AND the room type still has that many rooms to sell.
 * The second half matters: bookings with no room assigned yet, group holds and unconverted
 * channel bookings take a room of the type without saying which. That many free rooms are held
 * back, the highest room numbers first, so the open rooms never exceed the real count (D-7).
 */
export async function assignUnits(opts: {
  propertyId: string;
  roomTypeId: string;
  from: Date;
  to: Date;
  nights: ChannelNight[];
}): Promise<ChannelUnitPlan[]> {
  const { propertyId, roomTypeId, from, to, nights } = opts;
  const rooms = await prisma.room.findMany({
    where: { propertyId, roomTypeId },
    select: { id: true, roomNumber: true, status: true },
    orderBy: { roomNumber: "asc" },
  });
  const stays = await prisma.roomAssignment.findMany({
    where: {
      roomId: { in: rooms.map((r) => r.id) },
      startDate: { lt: to },
      endDate: { gt: from },
      reservation: { status: { in: INVENTORY_HOLDING_STATUSES } },
    },
    select: { roomId: true, startDate: true, endDate: true },
  });
  const taken = new Set<string>();
  for (const s of stays) {
    // Noon steps, so a daylight-saving change cannot skip or repeat a night.
    for (let t = dayStartMs(s.startDate) + 43_200_000; t < dayStartMs(s.endDate); t += 86_400_000) {
      taken.add(`${s.roomId}|${formatLocalDay(t)}`);
    }
  }

  const units: ChannelUnitPlan[] = rooms.map((r) => ({ roomId: r.id, roomNumber: r.roomNumber, nights: [] }));
  for (const night of nights) {
    let left = night.available;
    rooms.forEach((room, i) => {
      const free = !UNSELLABLE_ROOM_STATUSES.includes(room.status) && !taken.has(`${room.id}|${night.date}`);
      const available = free && left > 0;
      if (available) left -= 1;
      units[i].nights.push({ date: night.date, available, closed: night.closed });
    });
  }
  return units;
}
