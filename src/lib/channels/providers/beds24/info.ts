import type { ProviderInfo } from "@/lib/channels/providers/info";

// Everything the screens say that is specific to Beds24. Safe to import in the browser: no
// client code, no credentials.
export const beds24Info: ProviderInfo = {
  id: "BEDS24",
  displayName: "Beds24",
  retired: false,
  propertyIdExample: "e.g. 123456",
  propertyIdPattern: { regex: /^\d+$/, message: "The Beds24 property id is a number" },
  propertyIdHelp: "The number shown for this property in Beds24 (Settings → Properties).",
  setupFields: [{ key: "inviteCode", label: "Invite code", requiredMessage: "An invite code is required" }],
  platformAccountOnly: false,
  inviteCodeHelp:
    "In Beds24: Settings → Apps & Integrations → API → Invite codes. Generate a code for this property. An invite code can only be used once.",
  webhookHelp: "paste it into Beds24 (Settings → Properties → Access → Booking webhooks)",
  rateIdColumn: "Price slot (1–16)",
  rateIdExample: "e.g. 1",
  rateMappingHelp:
    "Beds24 stores prices in sixteen numbered slots per room rather than named rates. Enter which slot each plan should publish to — mapping is optional; a property can share availability on a single default rate before per-plan mapping exists.",
};
