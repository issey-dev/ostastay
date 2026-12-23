import { NextResponse } from "next/server";
import { findLink, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { pushAvailabilityForLink } from "@/lib/channels/push";

// Push availability for one link, on demand.
//   ?dryRun=1  returns the exact body that WOULD be sent, sending nothing. Allowed while sharing
//              is off: inspecting it before it reaches an OTA is the point.
//   (default)  really sends; pushAvailabilityForLink refuses unless sharing is on.
// A real push is also in the activity log: the exchange log says what was sent, this says WHO
// chose to send it outside the schedule.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { searchParams } = new URL(request.url);
    const dryRun = searchParams.get("dryRun") === "1";
    const days = Number.parseInt(searchParams.get("days") ?? "", 10);

    const ctx = await requireChannelAdmin(dryRun ? "view" : "update");
    const link = await findLink((await params).id);
    const { enterpriseId } = link.connection;
    const result = await pushAvailabilityForLink({
      enterpriseId,
      linkId: link.id,
      dryRun,
      days: Number.isFinite(days) ? days : undefined,
      from: searchParams.get("from"),
    });

    if (["PUSHED", "SENT", "PARTIAL"].includes(result.status)) {
      await logChannelActivity(ctx, {
        enterpriseId,
        action: "UPDATE",
        description: `Sent availability for ${result.propertyName} (${result.roomTypeCount} room type(s), ${result.nightCount} nights)`,
        entityType: "ChannelPropertyLink",
        entityId: link.id,
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    return channelErrorResponse(error);
  }
}
