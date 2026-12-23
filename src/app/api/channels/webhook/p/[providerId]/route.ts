import { NextResponse } from "next/server";
import { findSignedConnection } from "@/lib/channels/inbound/signed-request";
import { handleBookingWebhook } from "@/lib/channels/inbound/webhook";
import { getProvider } from "@/lib/channels/providers/registry";

// Inbound booking webhook for vendors that sign their requests: one URL per vendor, with the
// property named in the body. Vendors without signatures use ../../[token]/route.ts.
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ providerId: string }> }) {
  const startedAt = Date.now();
  const provider = getProvider((await params).providerId);

  // Read as text: the signature covers the exact bytes sent, not a re-serialised object.
  const rawBody = await request.text();
  let body: unknown = null;
  try {
    body = JSON.parse(rawBody);
  } catch {
    body = null;
  }

  const connection = await findSignedConnection({
    provider,
    externalPropertyId: provider.webhookPropertyId?.(body) ?? null,
    headers: request.headers,
    rawBody,
  });
  // One answer for every failure (unknown vendor, unknown property, bad signature), so none of
  // them can be probed for.
  if (!connection) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return handleBookingWebhook({ connection, provider, body, startedAt });
}
