import { prisma } from "@/lib/db";
import { ForbiddenError } from "@/lib/scope";
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info";

// A channel manager can be a paid add-on (ProviderInfo.addonModule), switched on per enterprise by
// Osta. Without it nothing new can be connected, and an existing connection is kept but paused:
// its pushes and polls stop. Bookings the vendor still delivers are stored all the same, because a
// guest at the OTA has already booked them.

export const BLOCKED_BY_LICENCE = "Blocked by licence: this channel manager is not enabled for this enterprise";

export async function isProviderLicensed(enterpriseId: string, providerId: string): Promise<boolean> {
  const { addonModule } = getProviderInfo(providerId);
  if (!addonModule) return true;
  const row = await prisma.enterpriseAddonAccess.findUnique({
    where: { enterpriseId_module: { enterpriseId, module: addonModule } },
    select: { enabled: true },
  });
  return !!row?.enabled;
}

export async function assertProviderLicensed(enterpriseId: string, providerId: string): Promise<void> {
  if (!(await isProviderLicensed(enterpriseId, providerId))) throw new ForbiddenError(BLOCKED_BY_LICENCE);
}

const CHANNEL_ADDONS = ACTIVE_PROVIDER_INFO.flatMap((p) => p.addonModule ?? []);

/** Every channel add-on that is on, as `enterpriseId|module`. For lists, instead of a query per row. */
export async function licensedChannelAddons(): Promise<Set<string>> {
  const rows = await prisma.enterpriseAddonAccess.findMany({
    where: { module: { in: CHANNEL_ADDONS }, enabled: true },
    select: { enterpriseId: true, module: true },
  });
  return new Set(rows.map((r) => `${r.enterpriseId}|${r.module}`));
}
