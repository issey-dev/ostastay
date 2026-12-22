import { prisma } from "@/lib/db";
import { ForbiddenError } from "@/lib/scope";
import { getProviderContext } from "@/lib/channels/connection";
import { assertProviderLicensed } from "@/lib/channels/licence";
import type { ProviderReadiness } from "@/lib/channels/provider";
import { getProvider } from "@/lib/channels/providers/registry";
import { pushAvailabilityForLink, PUSH_WINDOW_DAYS, type PushResult } from "@/lib/channels/push";
import { assertLinkInEnterprise, assertMappingComplete } from "@/lib/channels/sharing";
import { computeChannelAvailability, resolveWindow } from "@/lib/channels/sync";

// Some channel managers hold a hotel back until its data is known to be right, then switch it on
// once (capabilities.goLive). Before that: send a year of prices ahead, which the vendor stores
// without publishing. After it: send the room counts at once, since those cannot be sent ahead.

async function load(enterpriseId: string, linkId: string) {
  const link = await assertLinkInEnterprise(linkId, enterpriseId);
  const provider = getProvider(link.connection.provider);
  if (!provider.goLive) throw new ForbiddenError(`${provider.displayName} has no go-live step`);
  await assertProviderLicensed(enterpriseId, provider.id);
  return { link, provider, goLive: provider.goLive, context: await getProviderContext(link.connectionId) };
}

export async function getReadiness(enterpriseId: string, linkId: string): Promise<ProviderReadiness> {
  const { goLive, context } = await load(enterpriseId, linkId);
  return goLive.readiness(context);
}

/** Send a year of prices for the vendor to hold until go-live. Refused once live: prices would
 *  then be published, which is what the Share switch decides. */
export async function sendPricesAhead(enterpriseId: string, linkId: string): Promise<{ refused: string | null }> {
  const { provider, goLive, context } = await load(enterpriseId, linkId);
  await assertMappingComplete(enterpriseId, linkId);
  if ((await goLive.readiness(context)).live) throw new ForbiddenError("This property is already live. Prices are sent by sharing");
  const { from, to } = resolveWindow(null, PUSH_WINDOW_DAYS);
  const plan = await computeChannelAvailability({ enterpriseId, linkId, from, to });
  if (!plan.roomTypes.some((rt) => rt.nights.some((n) => Object.keys(n.prices).length > 0))) {
    throw new ForbiddenError("There are no prices to send: map the rate plans and enter their prices in the price calendar first");
  }
  return goLive.sendAhead(provider.buildAvailabilityPayload(plan).payload, context);
}

/** Switch the hotel on, start sharing, and send everything. */
export async function goLiveNow(enterpriseId: string, linkId: string): Promise<PushResult> {
  const { link, goLive, context } = await load(enterpriseId, linkId);
  await assertMappingComplete(enterpriseId, linkId);
  // Sharing first: from the moment the hotel is live its room counts must be ours, even if this
  // process stops before the push below. Until then a push is refused by the vendor, harmlessly.
  const share = (syncEnabled: boolean) => prisma.channelPropertyLink.update({ where: { id: linkId }, data: { syncEnabled } });
  await share(true);
  try {
    await goLive.switchOn(context);
  } catch (e) {
    // The answer may have been lost after the switch: stay sharing unless it is known not to be live.
    const live = await goLive.readiness(context).then((r) => r.live, () => null);
    if (live !== true) {
      if (live === false) await share(link.syncEnabled);
      throw e;
    }
  }
  return pushAvailabilityForLink({ enterpriseId, linkId });
}

/** For the Share switch: refuse while the vendor would refuse every push. */
export async function assertLiveIfNeeded(enterpriseId: string, linkId: string): Promise<void> {
  const link = await assertLinkInEnterprise(linkId, enterpriseId);
  await assertProviderLicensed(enterpriseId, link.connection.provider);
  const provider = getProvider(link.connection.provider);
  if (!provider.goLive) return;
  if (!(await getReadiness(enterpriseId, linkId)).live) throw new ForbiddenError(`Go live with ${provider.displayName} first. Going live turns sharing on`);
}
