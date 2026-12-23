import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { setPollLookbackHours, setRateLimitPauseThreshold } from "@/lib/channels/connection";
import { channelErrorResponse } from "@/lib/channels/http";
import { findConnection, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";

// One connection's settings; the field present says which:
//   { rateLimitPauseThreshold }  stop calling at this many credits left. Every hotel shares
//                                one account's credits, so this keeps one from using them all.
//   { pollLookbackHours }        how far back each scheduled booking check looks (null = 48h).
// A hotel connected to the wrong one there is disconnected and connected again: its rooms and
// rates have other ids.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await requireChannelAdmin("update");
    await findConnection(id);
    const body = (await request.json().catch(() => null)) ?? {};

    for (const [field, save] of [
      ["rateLimitPauseThreshold", setRateLimitPauseThreshold],
      ["pollLookbackHours", setPollLookbackHours],
    ] as const) {
      if (!(field in body)) continue;
      const value = body[field] === null ? null : Number(body[field]);
      try {
        return NextResponse.json({ connection: await save(id, value) });
      } catch (e) {
        // The setter's own message says what is allowed.
        return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid value" }, { status: 400 });
      }
    }

    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (error) {
    return channelErrorResponse(error);
  }
}

// Disconnects the property. Its mapping and received-booking records go with the connection;
// reservations already made from them stay.
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireChannelAdmin("delete");
    const existing = await findConnection(id);
    await prisma.channelConnection.delete({ where: { id } });
    await logChannelActivity(ctx, {
      enterpriseId: existing.enterpriseId,
      action: "DELETE",
      description: `Disconnected ${existing.property.name} from channel manager "${existing.name}"`,
      entityType: "ChannelConnection",
      entityId: id,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
