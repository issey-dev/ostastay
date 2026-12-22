import { NextResponse } from "next/server";
import { requireSession } from "@/lib/scope";
import { authorizeLink } from "@/lib/channels/hub-access";
import { assertLiveIfNeeded } from "@/lib/channels/go-live";
import { channelErrorResponse } from "@/lib/channels/http";
import { logActivity } from "@/lib/activity-log";
import {
  setRoomTypeMapping,
  setRatePlanMapping,
  setSyncEnabled,
} from "@/lib/channels/sharing";

// Mapping edits and the sharing switch for one property link.
//
// One PATCH handles three distinct edits (room-type mapping, rate-plan mapping, the sharing
// toggle) because they are all small mutations of the same aggregate and the UI saves them
// one at a time. The action is chosen by which fields are present.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireSession();
    await authorizeLink(ctx, id, "update");
    const body = await request.json().catch(() => null);

    // First, because a rate mapping can also name a room type.
    if (typeof body?.ratePlanId === "string") {
      await setRatePlanMapping({
        enterpriseId: ctx.enterpriseId,
        linkId: id,
        ratePlanId: body.ratePlanId,
        roomTypeId: typeof body.roomTypeId === "string" ? body.roomTypeId : null,
        externalRateId: typeof body.externalRateId === "string" ? body.externalRateId : "",
      });
      return NextResponse.json({ ok: true });
    }

    if (typeof body?.roomTypeId === "string") {
      await setRoomTypeMapping({
        enterpriseId: ctx.enterpriseId,
        linkId: id,
        roomTypeId: body.roomTypeId,
        externalRoomId: typeof body.externalRoomId === "string" ? body.externalRoomId : "",
        shared: typeof body.shared === "boolean" ? body.shared : undefined,
      });
      return NextResponse.json({ ok: true });
    }

    if (typeof body?.syncEnabled === "boolean") {
      // setSyncEnabled refuses to turn sharing ON while anything required is unmapped —
      // that ForbiddenError becomes a 403 with the real reason, which is what the operator
      // needs to see.
      if (body.syncEnabled) await assertLiveIfNeeded(ctx.enterpriseId, id);
      await setSyncEnabled({ enterpriseId: ctx.enterpriseId, linkId: id, enabled: body.syncEnabled });
      await logActivity({
        ctx,
        module: "INTEGRATIONS",
        action: "UPDATE",
        description: `${body.syncEnabled ? "Enabled" : "Disabled"} channel-manager sharing for a property`,
        entityType: "ChannelPropertyLink",
        entityId: id,
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json(
        { error: "That channel-manager id is already mapped to something else" },
        { status: 409 }
      );
    }
    return channelErrorResponse(error);
  }
}

// Unlinking is DISCONNECTING the property: DELETE /api/hub/connections/[id].
export async function DELETE() {
  return NextResponse.json(
    { error: "A property is disconnected from the channel manager by removing its connection on the Channel Manager page." },
    { status: 403 }
  );
}
