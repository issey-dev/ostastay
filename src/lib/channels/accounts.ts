import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { encryptCredentials, type StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelLogSink } from "@/lib/channels/core/types";
import type { ExternalProperty } from "@/lib/channels/provider";
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info";
import { getProvider } from "@/lib/channels/providers/registry";
import { ForbiddenError } from "@/lib/scope";

// The Uppsolut account at a channel manager whose customers never hold a key of their own
// (ProviderInfo.platformAccountOnly). One account per channel manager, managed only from the Osta
// console. Its key reaches EVERY customer's hotel there, so which hotel a connection names is
// always checked here and never left to a customer.

const ACCOUNT_NAME = "Uppsolut";
const whereAccount = (provider: string) => ({ provider_name: { provider, name: ACCOUNT_NAME } });

/** What the browser may know: never the key or the webhook secret. */
export type PublicAccount = {
  provider: string;
  configured: boolean;
  hasWebhookSecret: boolean;
  connectionCount: number;
  updatedAt: string | null;
};

export async function listAccounts(): Promise<PublicAccount[]> {
  const rows = await prisma.channelProviderAccount.findMany({
    where: { name: ACCOUNT_NAME },
    select: { provider: true, webhookSecret: true, updatedAt: true, _count: { select: { connections: true } } },
  });
  return ACTIVE_PROVIDER_INFO.filter((p) => p.platformAccountOnly).map((p) => {
    const row = rows.find((r) => r.provider === p.id);
    return {
      provider: p.id,
      configured: !!row,
      hasWebhookSecret: !!row?.webhookSecret,
      connectionCount: row?._count.connections ?? 0,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  });
}

function requirePlatformProvider(providerId: string) {
  if (!getProviderInfo(providerId).platformAccountOnly) {
    throw new ForbiddenError("This channel manager does not run on an Uppsolut account");
  }
  return getProvider(providerId);
}

/** Set the account's key. A key that cannot reach a hotel already connected is refused: every
 *  one of those connections would stop at once. */
export async function saveAccountKey(providerId: string, setup: Record<string, string>, sink?: ChannelLogSink): Promise<void> {
  const provider = requirePlatformProvider(providerId);
  const credentials = await provider.connect(setup, sink);
  const connected = await prisma.channelPropertyLink.findMany({
    where: { connection: { account: { provider: providerId, name: ACCOUNT_NAME } } },
    select: { externalPropertyId: true, property: { select: { name: true } } },
  });
  if (connected.length > 0) {
    const reachable = new Set((await provider.listProperties!(credentials, sink)).map((p) => p.id));
    const lost = connected.filter((c) => !reachable.has(c.externalPropertyId));
    if (lost.length > 0) {
      throw new ForbiddenError(`Not saved: this key cannot reach ${lost.map((l) => l.property.name).join(", ")}, already connected with the current one`);
    }
  }
  await prisma.channelProviderAccount.upsert({
    where: whereAccount(providerId),
    create: { provider: providerId, name: ACCOUNT_NAME, credentials: encryptCredentials(credentials) },
    update: { credentials: encryptCredentials(credentials) },
  });
}

export async function saveAccountWebhookSecret(providerId: string, secret: string): Promise<void> {
  requirePlatformProvider(providerId);
  const format = getProviderInfo(providerId).webhookSecretPattern;
  if (format && !format.regex.test(secret)) throw new ForbiddenError(format.message);
  const { count } = await prisma.channelProviderAccount.updateMany({
    where: { provider: providerId, name: ACCOUNT_NAME },
    data: { webhookSecret: encryptSecret(secret) },
  });
  if (count === 0) throw new ForbiddenError("Save the API key first");
}

async function loadAccount(providerId: string): Promise<{ id: string; credentials: StoredCredentials }> {
  const account = await prisma.channelProviderAccount.findUnique({ where: whereAccount(providerId), select: { id: true, credentials: true } });
  if (!account) throw new ForbiddenError(`Uppsolut's ${getProviderInfo(providerId).displayName} account is not set up yet. Add its API key first`);
  return { id: account.id, credentials: JSON.parse(decryptSecret(account.credentials)!) as StoredCredentials };
}

/** The hotels the account reaches, and which of our properties each is already connected to. */
export async function listAccountProperties(providerId: string, sink?: ChannelLogSink): Promise<(ExternalProperty & { connectedTo: string | null })[]> {
  const provider = requirePlatformProvider(providerId);
  const account = await loadAccount(providerId);
  const [hotels, links] = await Promise.all([
    provider.listProperties!(account.credentials, sink),
    prisma.channelPropertyLink.findMany({
      where: { connection: { accountId: account.id } },
      select: { externalPropertyId: true, property: { select: { name: true } } },
    }),
  ]);
  const taken = new Map(links.map((l) => [l.externalPropertyId, l.property.name]));
  return hotels.map((h) => ({ ...h, connectedTo: taken.get(h.id) ?? null }));
}

/** Check that a property may be connected to this hotel of the account. Throws the reason if not. */
export async function checkAccountProperty(
  opts: { provider: string; externalPropertyId: string; propertyId: string },
  sink?: ChannelLogSink
): Promise<{ accountId: string }> {
  const provider = requirePlatformProvider(opts.provider);
  const account = await loadAccount(opts.provider);
  const hotel = (await provider.listProperties!(account.credentials, sink)).find((h) => h.id === opts.externalPropertyId);
  if (!hotel) throw new ForbiddenError(`Uppsolut's ${provider.displayName} account has no hotel with the id ${opts.externalPropertyId}`);
  const property = await prisma.property.findUniqueOrThrow({ where: { id: opts.propertyId }, select: { defaultCurrency: true } });
  if (hotel.currency && hotel.currency !== property.defaultCurrency) {
    throw new ForbiddenError(`${hotel.name} sells in ${hotel.currency} at ${provider.displayName}, but this property's prices are in ${property.defaultCurrency}`);
  }
  return { accountId: account.id };
}

/**
 * Refuse a hotel that another connection on the account already uses: its bookings could no longer
 * be told apart. Runs inside the transaction that saves the connection, holding the account row so
 * two saves at once cannot both pass.
 */
export async function claimAccountProperty(
  tx: Prisma.TransactionClient,
  opts: { accountId: string; externalPropertyId: string; exceptPropertyId?: string }
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "ChannelProviderAccount" WHERE "id" = ${opts.accountId} FOR UPDATE`;
  const taken = await tx.channelPropertyLink.findFirst({
    where: {
      externalPropertyId: opts.externalPropertyId,
      connection: { accountId: opts.accountId },
      ...(opts.exceptPropertyId ? { propertyId: { not: opts.exceptPropertyId } } : {}),
    },
    select: { property: { select: { name: true } } },
  });
  if (taken) throw new ForbiddenError(`That hotel is already connected to ${taken.property.name}`);
}
