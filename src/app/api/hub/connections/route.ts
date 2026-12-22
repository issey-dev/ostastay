import { NextResponse } from "next/server";
import { requireSession, requirePropertySetup, toErrorResponse } from "@/lib/scope";
import { logActivity } from "@/lib/activity-log";
import { authorizePropertyParam } from "@/lib/channels/hub-access";
import { getPropertyConnection, createConnection } from "@/lib/channels/connection";
import { ChannelAuthError, ChannelApiError } from "@/lib/channels/core/errors";
import { getProvider, isConnectableProvider } from "@/lib/channels/providers/registry";
import { isProviderLicensed } from "@/lib/channels/licence";
import { ACTIVE_PROVIDER_INFO, getProviderInfo, readSetupInput } from "@/lib/channels/providers/info";

// A property's channel-manager connection (one per property) — see
// .agents/docs/HUB_CHANNEL_MANAGER_PLAN.md and src/lib/channels/hub-access.ts. ?propertyId=
// is required; the caller needs Property Setup (INTEGRATIONS) there.

// A stored channel-manager credential can move real inventory and accept real bookings.
// It is therefore WRITE-ONLY from the browser's point of view: nothing here ever returns a
// token, and there is deliberately no endpoint that reveals one.

export async function GET(request: Request) {
  try {
    const ctx = await requireSession();
    const propertyId = await authorizePropertyParam(ctx, request, "view");

    // Channel managers in this enterprise's licence that only Uppsolut can connect, to point to them.
    const connectedByUppsolut: string[] = [];
    for (const p of ACTIVE_PROVIDER_INFO) {
      if (p.platformAccountOnly && (await isProviderLicensed(ctx.enterpriseId, p.id))) connectedByUppsolut.push(p.id);
    }
    return NextResponse.json({ connection: await getPropertyConnection(propertyId), connectedByUppsolut });
  } catch (error) {
    const { status, body } = toErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

// Connect a property to the enterprise's OWN channel-manager account. Since 2026-10-14 each
// enterprise holds its own channel-manager account and connects its properties itself: the
// invite code comes from that account, so the property team is the one
// holding it. Uppsolut can still connect a property on a customer's behalf from the Osta
// console (src/app/api/osta/channels/connections) — both paths end in createConnection(),
// which re-checks the property, the one-connection rule and the license cap BEFORE the
// single-use invite code is spent.
export async function POST(request: Request) {
  try {
    const ctx = await requireSession();
    const body = await request.json().catch(() => null);
    const propertyId = typeof body?.propertyId === "string" ? body.propertyId : "";
    const externalPropertyId = typeof body?.externalPropertyId === "string" ? body.externalPropertyId.trim() : "";
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const provider = typeof body?.provider === "string" ? body.provider : "";

    if (!propertyId) return NextResponse.json({ error: "A property is required" }, { status: 400 });
    // Ownership + own-property + INTEGRATIONS create, before anything else is looked at.
    await requirePropertySetup(ctx, propertyId, "INTEGRATIONS", "create");

    if (!isConnectableProvider(provider)) {
      return NextResponse.json({ error: "Choose a supported channel manager" }, { status: 400 });
    }
    if (!externalPropertyId) {
      return NextResponse.json({ error: "The channel manager's property ID is required" }, { status: 400 });
    }
    if (!name) return NextResponse.json({ error: "A connection name is required" }, { status: 400 });
    if (getProviderInfo(provider).platformAccountOnly) {
      return NextResponse.json({ error: `${getProviderInfo(provider).displayName} is connected by Uppsolut. Contact Uppsolut to connect this property` }, { status: 403 });
    }
    const input = readSetupInput(provider, body);
    if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400 });

    const connection = await createConnection({ propertyId, externalPropertyId, name, setup: input.setup, provider });

    await logActivity({
      ctx,
      module: "INTEGRATIONS",
      action: "CREATE",
      description: `Connected channel manager "${name}" (${getProvider(provider).displayName} property ${externalPropertyId})`,
      entityType: "ChannelConnection",
      entityId: connection.id,
    });

    return NextResponse.json({ connection }, { status: 201 });
  } catch (error) {
    if (error instanceof ChannelAuthError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ChannelApiError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    const { status, body } = toErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
