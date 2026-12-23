import { NextResponse } from "next/server";
import { getReadiness, goLiveNow, sendPricesAhead } from "@/lib/channels/go-live";
import { findLink, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";

// Going live, for a channel manager that switches a hotel on once (src/lib/channels/go-live.ts).
//   GET                          the channel manager's own checks
//   POST { action: SEND_PRICES } send a year of prices ahead; nothing is published
//   POST { action: GO_LIVE }     switch on, turn sharing on and send everything
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("view");
    const link = await findLink((await params).id);
    return NextResponse.json(await getReadiness(link.connection.enterpriseId, link.id));
  } catch (error) {
    return channelErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireChannelAdmin("update");
    const link = await findLink((await params).id);
    const { enterpriseId, name } = link.connection;
    const action = (await request.json().catch(() => null))?.action;
    if (action !== "SEND_PRICES" && action !== "GO_LIVE") return NextResponse.json({ error: "Unknown action" }, { status: 400 });

    const result = action === "GO_LIVE" ? { push: await goLiveNow(enterpriseId, link.id) } : await sendPricesAhead(enterpriseId, link.id);
    await logChannelActivity(ctx, {
      enterpriseId,
      action: "UPDATE",
      description: action === "GO_LIVE" ? `Went live on "${name}" and turned sharing on` : `Sent a year of prices ahead of going live on "${name}"`,
      entityType: "ChannelPropertyLink",
      entityId: link.id,
    });
    return NextResponse.json(result);
  } catch (error) {
    return channelErrorResponse(error);
  }
}
