import { ACTIVE_PROVIDER_INFO, type ProviderInfo } from "@/lib/channels/providers/info";
import { PROVIDERS } from "@/lib/channels/providers/registry";
import type { ChannelProvider } from "@/lib/channels/provider";
import { tokenCmProvider } from "./index";
import { tokenCmInfo } from "./info";

// Makes the test vendor connectable for the test file that imports this (vitest loads the
// modules afresh for each file). tests/helpers/channel.ts imports it.
if (!PROVIDERS.includes(tokenCmProvider)) {
  (PROVIDERS as ChannelProvider[]).push(tokenCmProvider);
  (ACTIVE_PROVIDER_INFO as ProviderInfo[]).push(tokenCmInfo);
}
