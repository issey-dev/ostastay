import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";
import { hashWebhookToken } from "@/lib/channels/webhook-token";
import { handleBookingWebhook } from "@/lib/channels/inbound/webhook";

// Inbound booking webhook — the channel manager calling US.
//
// For vendors that do not sign their webhooks; those that do use ../p/[providerId]/route.ts. No
// supported channel manager uses it now: it is kept for the next one, and to tell Beds24, which
// may still be calling hotels' old URLs, that it is gone (410).
//
// The caller is the channel manager, not a user, so there is no session: a high-entropy secret in
// the URL is what authenticates it.
//
// The secret is stored ONLY as a SHA-256 hash (see src/lib/channels/webhook-token.ts), so
// this route hashes what arrives and looks the connection up by that. A database dump
// therefore yields hashes, not working webhook URLs.
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const startedAt = Date.now();
  const { token } = await params;

  // The lookup IS the authentication: a row only comes back when the stored hash equals
  // the hash of the token just presented. Nothing further to compare — see the closing
  // note in src/lib/channels/webhook-token.ts for why the old post-lookup timing-safe
  // compare is not merely redundant here but tautological.
  const connection = token
    ? await prisma.channelConnection.findUnique({
        where: { webhookTokenHash: hashWebhookToken(token) },
        select: { id: true, enterpriseId: true, name: true, provider: true, propertyId: true },
      })
    : null;

  if (!connection) {
    // Deliberately terse and identical for a bad token and an unknown one — a webhook URL
    // is a credential, and a distinguishable response would let it be probed.
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const provider = getProvider(connection.provider);
  // Its code is gone, so the body cannot be read: say so rather than answer 200 and drop it.
  if (provider.retired) {
    return NextResponse.json({ error: RETIRED_MESSAGE }, { status: 410 });
  }

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  return handleBookingWebhook({ connection, provider, body, startedAt });
}
