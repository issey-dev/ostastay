import type { ProviderInfo } from "@/lib/channels/providers/info";

// Everything the screens say that is specific to ZimmerStack. Safe to import in the browser.
export const zimmerStackInfo: ProviderInfo = {
  id: "ZIMMERSTACK",
  displayName: "ZimmerStack",
  retired: false,
  propertyIdExample: "e.g. 61",
  propertyIdPattern: { regex: /^\d+$/, message: "The ZimmerStack property id is a number" },
  propertyIdHelp: "The number ZimmerStack gives this hotel, shown in the partner portal.",
  setupFields: [{ key: "apiKey", label: "API key", requiredMessage: "An API key is required" }],
  platformAccountOnly: true,
  addonModule: "CHANNEL_ZIMMERSTACK",
  webhookSecretPattern: { regex: /^whsec_[A-Za-z0-9+/=]{16,}$/, message: "The signing secret starts with whsec_" },
  inviteCodeHelp:
    "In the ZimmerStack partner portal, create a company key with the scopes ari:read, ari:write, channel-bookings:read and direct-bookings:read. It is shown only once.",
  webhookHelp:
    "add it as a webhook endpoint in the ZimmerStack partner portal. Choose all channel.booking and direct.booking events, and include guest contact details",
  rateIdColumn: "ZimmerStack rate plan ID",
  rateIdExample: "e.g. 901",
  rateMappingHelp:
    "A ZimmerStack rate plan belongs to one room type, so each of your plans is matched once per room type.",
};
