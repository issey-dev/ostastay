import { NextResponse } from "next/server";
import { requireSession } from "@/lib/scope";
import { logActivity } from "@/lib/activity-log";
import { getReadiness, goLiveNow, sendPricesAhead } from "@/lib/channels/go-live";
import { authorizeLink } from "@/lib/channels/hub-access";
import { channelErrorResponse } from "@/lib/channels/http";

// Going live, for a channel manager that switches a hotel on once (src/lib/channels/go-live.ts).
//   GET                          the channel manager's own checks
//   POST { action: SEND_PRICES } send a year of prices ahead; nothing is published
//   POST { action: GO_LIVE }     switch on, turn sharing on and send everything
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireSession();
    await authorizeLink(ctx, id, "view");
    return NextResponse.json(await getReadiness(ctx.enterpriseId, id));
  } catch (error) {
    return channelErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireSession();
    const link = await authorizeLink(ctx, id, "update");
    const action = (await request.json().catch(() => null))?.action;
    if (action !== "SEND_PRICES" && action !== "GO_LIVE") return NextResponse.json({ error: "Unknown action" }, { status: 400 });

    const result = action === "GO_LIVE" ? { push: await goLiveNow(ctx.enterpriseId, id) } : await sendPricesAhead(ctx.enterpriseId, id);
    await logActivity({
      ctx,
      module: "INTEGRATIONS",
      action: "UPDATE",
      description: action === "GO_LIVE" ? `Went live on "${link.connection.name}" and turned sharing on` : `Sent a year of prices ahead of going live on "${link.connection.name}"`,
      entityType: "ChannelPropertyLink",
      entityId: id,
    });
    return NextResponse.json(result);
  } catch (error) {
    return channelErrorResponse(error);
  }
}
