import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createConnection, listAllConnections } from "@/lib/channels/connection";
import { channelErrorResponse } from "@/lib/channels/http";
import { licensedChannelAddons } from "@/lib/channels/licence";
import { logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { getProviderInfo, readSetupInput } from "@/lib/channels/providers/info";
import { getProvider, isConnectableProvider } from "@/lib/channels/providers/registry";

// Every customer property's channel-manager connection. See src/lib/channels/osta-access.ts for
// who may use these routes. Credentials are write-only: listAllConnections() has no token fields.

export async function GET() {
  try {
    await requireChannelAdmin("view");
    return NextResponse.json({ connections: await listAllConnections(), channelAddons: [...(await licensedChannelAddons())] });
  } catch (error) {
    return channelErrorResponse(error);
  }
}

// Connect one customer property (one connection per property).
export async function POST(request: Request) {
  try {
    const ctx = await requireChannelAdmin("create");
    const body = await request.json().catch(() => null);
    const text = (key: string) => (typeof body?.[key] === "string" ? (body[key] as string).trim() : "");
    const [propertyId, externalPropertyId, name, provider] = [text("propertyId"), text("externalPropertyId"), text("name"), text("provider")];

    const missing = !propertyId
      ? "A property is required"
      : !isConnectableProvider(provider)
        ? "Choose a supported channel manager"
        : !externalPropertyId
          ? "The channel manager's property ID is required"
          : !name
            ? "A connection name is required"
            : null;
    if (missing) return NextResponse.json({ error: missing }, { status: 400 });

    const input = getProviderInfo(provider).platformAccountOnly ? { ok: true as const, setup: {} } : readSetupInput(provider, body);
    if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400 });

    // STANDARD only: a connection on the INTERNAL (Osta) enterprise could only be a mistake.
    const property = await prisma.property.findUnique({
      where: { id: propertyId },
      select: { name: true, enterpriseId: true, enterprise: { select: { type: true } } },
    });
    if (!property || property.enterprise.type !== "STANDARD") return NextResponse.json({ error: "Property not found" }, { status: 404 });

    const connection = await createConnection({ propertyId, externalPropertyId, name, setup: input.setup, provider });
    await logChannelActivity(ctx, {
      enterpriseId: property.enterpriseId,
      action: "CREATE",
      description: `Connected channel manager "${name}" (${getProvider(provider).displayName}) for ${property.name}`,
      entityType: "ChannelConnection",
      entityId: connection.id,
    });
    return NextResponse.json({ connection }, { status: 201 });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
