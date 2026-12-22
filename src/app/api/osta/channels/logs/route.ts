import { NextResponse } from "next/server";
import { connectionParam, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { listSyncLogs } from "@/lib/channels/sync-log";

// The exchange log of one connection's property (?connectionId=), inbound and outbound. By
// property, so attempts made before the connection existed are included.
//
// Read-only by design: entries are written by the sync path, redacted, and there is no delete
// endpoint. Retention is a scheduled prune (pruneSyncLogs), not a button.
export async function GET(request: Request) {
  try {
    await requireChannelAdmin("view");
    const { enterpriseId, propertyId } = await connectionParam(request);
    const { searchParams } = new URL(request.url);
    const limit = Number.parseInt(searchParams.get("limit") ?? "", 10);
    return NextResponse.json(
      await listSyncLogs(enterpriseId, {
        propertyId,
        direction: searchParams.get("direction") ?? undefined,
        outcome: searchParams.get("outcome") ?? undefined,
        cursor: searchParams.get("cursor") ?? undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
      })
    );
  } catch (error) {
    return channelErrorResponse(error);
  }
}
