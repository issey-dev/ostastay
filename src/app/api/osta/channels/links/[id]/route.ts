import { NextResponse } from "next/server";
import { findLink, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { assertLiveIfNeeded } from "@/lib/channels/go-live";
import { channelErrorResponse } from "@/lib/channels/http";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";
import { listPropertyLinks, setRatePlanMapping, setRoomTypeMapping, setSyncEnabled } from "@/lib/channels/sharing";

// One property's mapping and sharing switch.

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("view");
    const link = await findLink((await params).id);
    const [full] = await listPropertyLinks(link.connection.enterpriseId, link.propertyId);
    return NextResponse.json({ link: full });
  } catch (error) {
    return channelErrorResponse(error);
  }
}

// Handles three small edits (room-type mapping, rate-plan mapping, the sharing switch); the
// fields present say which.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireChannelAdmin("update");
    const { connection, property } = await findLink(id);
    const { enterpriseId } = connection;
    const body = await request.json().catch(() => null);

    // First, because a rate mapping can also name a room type.
    if (typeof body?.ratePlanId === "string") {
      await setRatePlanMapping({
        enterpriseId,
        linkId: id,
        ratePlanId: body.ratePlanId,
        roomTypeId: typeof body.roomTypeId === "string" ? body.roomTypeId : null,
        externalRateId: typeof body.externalRateId === "string" ? body.externalRateId : "",
      });
      return NextResponse.json({ ok: true });
    }

    if (typeof body?.roomTypeId === "string") {
      await setRoomTypeMapping({
        enterpriseId,
        linkId: id,
        roomTypeId: body.roomTypeId,
        externalRoomId: typeof body.externalRoomId === "string" ? body.externalRoomId : "",
        shared: typeof body.shared === "boolean" ? body.shared : undefined,
      });
      return NextResponse.json({ ok: true });
    }

    if (typeof body?.syncEnabled === "boolean") {
      if (body.syncEnabled) {
        if (getProvider(connection.provider).retired) return NextResponse.json({ error: RETIRED_MESSAGE }, { status: 403 });
        await assertLiveIfNeeded(enterpriseId, id);
      }
      // Refuses to turn sharing ON while anything required is unmapped, with the reason.
      await setSyncEnabled({ enterpriseId, linkId: id, enabled: body.syncEnabled });
      await logChannelActivity(ctx, {
        enterpriseId,
        action: "UPDATE",
        description: `${body.syncEnabled ? "Turned on" : "Turned off"} channel sharing for ${property.name}`,
        entityType: "ChannelPropertyLink",
        entityId: id,
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "That channel-manager id is already mapped to something else" }, { status: 409 });
    }
    return channelErrorResponse(error);
  }
}
