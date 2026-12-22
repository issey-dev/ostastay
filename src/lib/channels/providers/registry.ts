import type { ChannelProvider } from "@/lib/channels/provider";
import { beds24Provider } from "@/lib/channels/providers/beds24";
import { zimmerStackProvider } from "@/lib/channels/providers/zimmerstack";
import { getProviderInfo } from "@/lib/channels/providers/info";
import { retiredProvider } from "@/lib/channels/providers/retired";

// The one place a new channel manager gets wired in. Adding a provider is: implement
// ChannelProvider in providers/<vendor>/, add it to this list and its wording to info.ts —
// the engine, jobs and API routes resolve providers through getProvider() and need no change.
//
// There is deliberately no default provider: whoever creates a connection names one.
export const PROVIDERS: readonly ChannelProvider[] = [beds24Provider, zimmerStackProvider];

/** Never throws. An id with no code behind it comes back as a retired provider, so old logs
 *  and bookings still display; its actions refuse. */
export function getProvider(id: string): ChannelProvider {
  return PROVIDERS.find((p) => p.id === id) ?? retiredProvider(id, getProviderInfo(id).displayName);
}

/** Can a new connection be made to this provider? */
export function isConnectableProvider(id: string): boolean {
  return PROVIDERS.some((p) => p.id === id);
}
