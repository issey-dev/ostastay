import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { CONNECTION_STATUS } from "@/lib/channels/connection";
import { licensedChannelAddons } from "@/lib/channels/licence";
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info";

// The two ways a connection's state is read. A hotel sees only connected or not connected
// (owner, 2026-12-22; DECISIONS.md); Osta sees what is wrong.

/**
 * Of these properties, the ones really selling through their channel manager: the connection
 * works, its add-on is on and sharing is on. Anything less is "not connected" to the hotel.
 */
export async function connectedPropertyIds(propertyIds: string[]): Promise<Set<string>> {
  const rows = await prisma.channelConnection.findMany({
    where: { propertyId: { in: propertyIds }, status: CONNECTION_STATUS.CONNECTED, propertyLinks: { some: { syncEnabled: true } } },
    select: { propertyId: true, enterpriseId: true, provider: true },
  });
  if (rows.length === 0) return new Set();
  const licensed = await licensedChannelAddons();
  return new Set(
    rows
      .filter(({ enterpriseId, provider }) => {
        const { retired, addonModule } = getProviderInfo(provider);
        return !retired && (!addonModule || licensed.has(`${enterpriseId}|${addonModule}`));
      })
      .map((r) => r.propertyId)
  );
}

type StatusFields = { status: string; provider: string; lastError?: string | null };

/** For Osta. A connection to a removed channel manager exchanges nothing, whatever its last status. */
export function ostaConnectionStatus(c: StatusFields): string {
  return getProviderInfo(c.provider).retired ? CONNECTION_STATUS.ERROR : c.status;
}

export function ostaConnectionError(c: StatusFields): string | null {
  const { retired, displayName } = getProviderInfo(c.provider);
  return retired ? `${displayName} is no longer supported. Disconnect it, then connect the property again` : (c.lastError ?? null);
}

/** The connections Osta has to act on. */
export const failingConnectionsWhere = (): Prisma.ChannelConnectionWhereInput => ({
  OR: [{ status: CONNECTION_STATUS.ERROR }, { provider: { notIn: ACTIVE_PROVIDER_INFO.map((p) => p.id) } }],
});
