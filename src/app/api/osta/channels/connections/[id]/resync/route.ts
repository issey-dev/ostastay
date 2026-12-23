import { NextResponse } from "next/server";
import { channelErrorResponse } from "@/lib/channels/http";
import { convertEligibleBookings } from "@/lib/channels/inbound/convert";
import { MAX_RESYNC_LOOKBACK_HOURS, pollConnection } from "@/lib/channels/inbound/poll";
import { findConnection, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";

// Read bookings again over a longer window, once, and convert what it recovers. For an outage
// LONGER than the scheduled check's window; anything shorter heals by itself. Safe with any
// window: a booking already known is updated, never duplicated.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireChannelAdmin("update");
    const existing = await findConnection((await params).id);
    const hours = Number((await request.json().catch(() => null))?.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_RESYNC_LOOKBACK_HOURS) {
      return NextResponse.json({ error: `Lookback must be a whole number of hours between 1 and ${MAX_RESYNC_LOOKBACK_HOURS}` }, { status: 400 });
    }

    // A failed poll is a recorded outcome with its reason, not an HTTP error.
    const poll = await pollConnection(existing.id, { lookbackHours: hours });
    const converted =
      poll.status === "POLLED" ? (await convertEligibleBookings(existing.enterpriseId)).filter((r) => r.status === "CONVERTED").length : 0;

    await logChannelActivity(ctx, {
      enterpriseId: existing.enterpriseId,
      action: "RUN",
      description: `Deep resync (${hours}h lookback) on "${existing.name}": ${poll.status}, ${poll.received} received, ${poll.created} new, ${poll.updated} updated, ${converted} converted`,
      entityType: "ChannelConnection",
      entityId: existing.id,
    });
    return NextResponse.json({ poll, converted });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
