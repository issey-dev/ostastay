import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { connectionParam, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";

// Bookings received through one connection (?connectionId=), for troubleshooting. Osta never sees
// guests (owner, 2026-11-07; DECISIONS.md), so no name, contact or raw payload is returned: the
// channel's reference is what identifies a booking here.
export async function GET(request: Request) {
  try {
    await requireChannelAdmin("view");
    const { id: connectionId } = await connectionParam(request);
    const { searchParams } = new URL(request.url);
    const filter = searchParams.get("filter");
    const limit = Math.min(Math.max(Number.parseInt(searchParams.get("limit") ?? "50", 10) || 50, 1), 200);

    const [rows, unacknowledgedOverbookings, withProblems] = await Promise.all([
      prisma.channelInboundBooking.findMany({
        where: {
          connectionId,
          ...(filter === "overbookings" ? { isOverbooking: true } : {}),
          ...(filter === "problems" ? { problem: { not: null } } : {}),
        },
        orderBy: { receivedAt: "desc" },
        take: limit,
        select: {
          id: true,
          externalBookingId: true,
          channelName: true,
          source: true,
          status: true,
          externalRoomId: true,
          arrival: true,
          departure: true,
          channelStatus: true,
          problem: true,
          isOverbooking: true,
          overbookingNote: true,
          acknowledgedAt: true,
          receivedAt: true,
          roomType: { select: { name: true } },
          // The reservation this booking was converted into (status CONVERTED).
          reservation: { select: { confirmationNo: true } },
        },
      }),
      prisma.channelInboundBooking.count({ where: { connectionId, isOverbooking: true, acknowledgedAt: null } }),
      prisma.channelInboundBooking.count({ where: { connectionId, problem: { not: null } } }),
    ]);

    return NextResponse.json({
      bookings: rows.map(({ roomType, ...r }) => ({ ...r, roomTypeName: roomType?.name ?? null })),
      unacknowledgedOverbookings,
      withProblems,
    });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
