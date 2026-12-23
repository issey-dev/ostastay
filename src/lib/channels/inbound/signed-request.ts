import { prisma } from "@/lib/db";
import { decryptSecret } from "@/lib/secret-crypto";
import type { ChannelProvider } from "@/lib/channels/provider";

/**
 * Which connection a signed request from a vendor is for, or null.
 *
 * The property id in the request only says which secrets to try; the signature is the
 * authentication. An external property id is typed in by an operator and is unique only within
 * one connection, so two connections can carry the same one. If the signature fits more than one
 * (both on the same platform account) the request is refused: guessing would hand one hotel's
 * bookings or rates to another.
 */
export async function findSignedConnection(opts: {
  provider: ChannelProvider;
  externalPropertyId: string | null;
  headers: Headers;
  rawBody: string;
}) {
  const { provider, externalPropertyId, headers, rawBody } = opts;
  if (!provider.verifySignature || !externalPropertyId) return null;

  const candidates = await prisma.channelConnection.findMany({
    where: { provider: provider.id, propertyLinks: { some: { externalPropertyId } } },
    select: {
      id: true, enterpriseId: true, name: true, provider: true, propertyId: true, webhookSecret: true,
      account: { select: { webhookSecret: true } },
      propertyLinks: { select: { id: true, syncEnabled: true } },
    },
  });
  const matches = candidates.filter((c) => {
    const secret = decryptSecret(c.account?.webhookSecret ?? c.webhookSecret);
    return !!secret && provider.verifySignature!(headers, rawBody, secret);
  });
  return matches.length === 1 ? matches[0] : null;
}
