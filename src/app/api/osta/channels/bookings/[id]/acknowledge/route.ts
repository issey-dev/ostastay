import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";

// Acknowledge a flagged booking: "the hotel has dealt with this". It also clears the overbooking
// from the hotel's Hub overview. The flag and its note stay on the record, and ingest.ts clears
// the acknowledgement if the booking changes while still overbooked.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireChannelAdmin("update");
    const booking = await prisma.channelInboundBooking.findUnique({
      where: { id },
      select: { enterpriseId: true, externalBookingId: true, isOverbooking: true },
    });
    if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });

    await prisma.channelInboundBooking.update({ where: { id }, data: { acknowledgedAt: new Date(), acknowledgedById: ctx.userId } });
    await logChannelActivity(ctx, {
      enterpriseId: booking.enterpriseId,
      action: "UPDATE",
      description: `Acknowledged channel booking ${booking.externalBookingId}${booking.isOverbooking ? " (overbooking)" : ""}`,
      entityType: "ChannelInboundBooking",
      entityId: id,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
