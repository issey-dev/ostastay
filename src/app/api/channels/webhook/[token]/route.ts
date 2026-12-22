import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getProvider } from "@/lib/channels/providers/registry";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";
import { hashWebhookToken } from "@/lib/channels/webhook-token";
import { handleBookingWebhook } from "@/lib/channels/inbound/webhook";

// Inbound booking webhook — the channel manager calling US.
//
// Not a session route: the caller is Beds24, not a user, so requireSession() has nothing to
// check. It is authenticated by a per-connection secret embedded in the URL, which the
// operator copies into Beds24's webhook settings.
//
// A URL secret rather than a payload signature DELIBERATELY: Beds24's signing scheme is not
// publicly documented, so building signature verification would mean guessing at a security
// mechanism — the one place a guess is least acceptable. A high-entropy URL secret is
// verifiable today and works regardless of what signing Beds24 does or does not offer. If a
// documented signature scheme turns out to exist, it should be added ON TOP of this. Vendors
// that do sign use ../p/[providerId]/route.ts.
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
