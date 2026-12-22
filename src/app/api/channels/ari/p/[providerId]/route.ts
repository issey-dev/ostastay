import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { findSignedConnection } from "@/lib/channels/inbound/signed-request";
import { BLOCKED_BY_LICENCE, isProviderLicensed } from "@/lib/channels/licence";
import { getProvider } from "@/lib/channels/providers/registry";
import { computeChannelAvailability, resolveWindow } from "@/lib/channels/sync";

// Availability and rates for vendors that read them from US (capabilities.syncDirection PULL)
// instead of being sent them. Same plan, same rules as a push (src/lib/channels/push.ts).
export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;

export async function POST(request: Request, { params }: { params: Promise<{ providerId: string }> }) {
  const startedAt = Date.now();
  const provider = getProvider((await params).providerId);
  const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });
  if (provider.capabilities.syncDirection !== "PULL" || !provider.parseAriRequest || !provider.renderAriResponse) {
    return notFound();
  }

  const rawBody = await request.text();
  const asked = provider.parseAriRequest(rawBody);
  const connection = await findSignedConnection({
    provider,
    externalPropertyId: asked?.externalPropertyId ?? null,
    headers: request.headers,
    rawBody,
  });
  const link = connection?.propertyLinks[0];
  if (!asked || !connection || !link) return notFound();

  const days = Math.round((asked.to.getTime() - asked.from.getTime()) / DAY_MS);
  if (!(days >= 1)) return NextResponse.json({ error: "The date range is empty" }, { status: 400 });
  // The operator's consent to publish, exactly as for a push.
  if (!link.syncEnabled) return NextResponse.json({ error: "Sharing is off for this property" }, { status: 403 });

  if (!(await isProviderLicensed(connection.enterpriseId, provider.id))) return NextResponse.json({ error: BLOCKED_BY_LICENCE }, { status: 403 });

  // resolveWindow caps the length, so one request cannot ask for unbounded work.
  const { from, to } = resolveWindow(asked.from.toISOString(), days);
  const plan = await computeChannelAvailability({ enterpriseId: connection.enterpriseId, linkId: link.id, from, to });
  // Not an empty success: a vendor could read that as "close everything".
  if (plan.roomTypes.length === 0) {
    return NextResponse.json({ error: "No room types are mapped and shared" }, { status: 409 });
  }

  await prisma.channelSyncLog
    .create({
      data: {
        enterpriseId: connection.enterpriseId,
        propertyId: connection.propertyId,
        connectionId: connection.id,
        connectionName: connection.name,
        direction: "OUTBOUND",
        operation: "ari.read",
        endpoint: "/api/channels/ari",
        ok: true,
        httpStatus: 200,
        latencyMs: Date.now() - startedAt,
        requestSummary: JSON.stringify({ from: plan.from, to: plan.to }),
        responseSummary: JSON.stringify({ roomTypes: plan.roomTypes.length }),
      },
    })
    .catch((e) => console.error("could not log availability read", e));

  const { contentType, body } = provider.renderAriResponse(plan);
  return new Response(body, { headers: { "Content-Type": contentType, "Cache-Control": "no-store" } });
}
