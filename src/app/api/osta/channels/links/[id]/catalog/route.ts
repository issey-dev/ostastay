import { NextResponse } from "next/server";
import { getProviderContext } from "@/lib/channels/connection";
import { findLink, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { assertProviderLicensed } from "@/lib/channels/licence";
import { getProvider } from "@/lib/channels/providers/registry";

// The channel manager's own rooms and rates for this property, to pick from when mapping. Read
// live; null for a channel manager that has no such list.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("view");
    const link = await findLink((await params).id);
    const provider = getProvider(link.connection.provider);
    if (!provider.fetchCatalog) return NextResponse.json({ catalog: null });
    await assertProviderLicensed(link.connection.enterpriseId, provider.id);
    try {
      return NextResponse.json({ catalog: await provider.fetchCatalog(await getProviderContext(link.connectionId)) });
    } catch (e) {
      return NextResponse.json({ error: provider.toConnectionError(e) }, { status: 502 });
    }
  } catch (error) {
    return channelErrorResponse(error);
  }
}
