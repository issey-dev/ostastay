import { NextResponse } from "next/server";
import { requireSession } from "@/lib/scope";
import { getProviderContext } from "@/lib/channels/connection";
import { authorizeLink } from "@/lib/channels/hub-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { assertProviderLicensed } from "@/lib/channels/licence";
import { getProvider } from "@/lib/channels/providers/registry";

// The channel manager's own rooms and rates for this property, to pick from when mapping. Read
// live; null for a channel manager that has no such list.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const ctx = await requireSession();
    const link = await authorizeLink(ctx, id, "view");
    const provider = getProvider(link.connection.provider);
    if (!provider.fetchCatalog) return NextResponse.json({ catalog: null });
    await assertProviderLicensed(ctx.enterpriseId, provider.id);
    try {
      return NextResponse.json({ catalog: await provider.fetchCatalog(await getProviderContext(link.connectionId)) });
    } catch (e) {
      return NextResponse.json({ error: provider.toConnectionError(e) }, { status: 502 });
    }
  } catch (error) {
    return channelErrorResponse(error);
  }
}
