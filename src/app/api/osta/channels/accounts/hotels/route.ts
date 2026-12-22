import { NextResponse } from "next/server";
import { listAccountProperties } from "@/lib/channels/accounts";
import { makeLogSink } from "@/lib/channels/connection";
import { channelErrorResponse } from "@/lib/channels/http";
import { requireChannelAdmin } from "@/lib/channels/osta-access";
import { getProviderInfo } from "@/lib/channels/providers/info";

// The hotels Uppsolut's account reaches at ?provider=, read from the channel manager. Osta staff only.
export async function GET(request: Request) {
  try {
    const ctx = await requireChannelAdmin("view");
    const provider = new URL(request.url).searchParams.get("provider") ?? "";
    const sink = makeLogSink({ enterpriseId: ctx.enterpriseId, connectionName: `${getProviderInfo(provider).displayName} account` });
    return NextResponse.json({ hotels: await listAccountProperties(provider, sink) });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
