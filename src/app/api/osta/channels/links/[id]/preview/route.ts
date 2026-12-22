import { NextResponse } from "next/server";
import { findLink, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { computeChannelAvailability, resolveWindow } from "@/lib/channels/sync";

// What WOULD be published for this link: computed, never sent. It exists so the numbers can be
// checked against a real property before sharing is switched on, which is the only cheap moment
// to catch a mapping mistake. Afterwards, the OTAs find it.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("view");
    const link = await findLink((await params).id);
    const { searchParams } = new URL(request.url);
    const days = Number.parseInt(searchParams.get("days") ?? "14", 10);
    const { from, to } = resolveWindow(searchParams.get("from"), Number.isFinite(days) ? days : 14);
    return NextResponse.json(await computeChannelAvailability({ enterpriseId: link.connection.enterpriseId, linkId: link.id, from, to }));
  } catch (error) {
    return channelErrorResponse(error);
  }
}
