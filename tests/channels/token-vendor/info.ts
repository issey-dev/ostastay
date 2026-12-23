import type { ProviderInfo } from "@/lib/channels/providers/info";

// Everything the screens say that is specific to TokenCM. Safe to import in the browser: no
// client code, no credentials.
export const tokenCmInfo: ProviderInfo = {
  id: "TOKENCM",
  displayName: "TokenCM",
  retired: false,
  propertyIdExample: "e.g. 123456",
  propertyIdPattern: { regex: /^\d+$/, message: "The TokenCM property id is a number" },
  propertyIdHelp: "The number shown for this property in TokenCM (Settings → Properties).",
  setupFields: [{ key: "inviteCode", label: "Invite code", requiredMessage: "An invite code is required" }],
  platformAccountOnly: false,
  inviteCodeHelp:
    "In TokenCM: Settings → Apps & Integrations → API → Invite codes. Generate a code for this property. An invite code can only be used once.",
  webhookHelp: "paste it into TokenCM (Settings → Properties → Access → Booking webhooks)",
  rateIdColumn: "Price slot (1–16)",
  rateIdExample: "e.g. 1",
  rateMappingHelp:
    "TokenCM stores prices in sixteen numbered slots per room rather than named rates. Enter which slot each plan should publish to — mapping is optional; a property can share availability on a single default rate before per-plan mapping exists.",
};
