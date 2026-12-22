import type { ServiceAddon } from "@/lib/modules";
import { beds24Info } from "@/lib/channels/providers/beds24/info";
import { zimmerStackInfo } from "@/lib/channels/providers/zimmerstack/info";

// What the screens need to know about each channel manager: its name and its own wording.
// Kept apart from registry.ts so browser code never pulls in a vendor's API client.

export type SetupField = {
  /** The request body key, and the key connect() reads. */
  key: string;
  label: string;
  requiredMessage: string;
};

export type ProviderInfo = {
  /** Stored on ChannelConnection.provider. */
  id: string;
  /** Every user-facing string uses this, never a literal vendor name. */
  displayName: string;
  /** No longer supported: old connections, bookings and logs still display, nothing can run. */
  retired: boolean;
  propertyIdExample: string;
  propertyIdPattern?: { regex: RegExp; message: string };
  propertyIdHelp: string;
  /** What to ask for when connecting; the values go to the provider's connect(). */
  setupFields: readonly SetupField[];
  /** Runs only on Uppsolut's own account (accounts.ts): `setupFields` then set that account up, and
   *  customers cannot connect themselves. */
  platformAccountOnly: boolean;
  /** The paid add-on an enterprise needs for it (licence.ts). Absent: open to everyone. */
  addonModule?: ServiceAddon;
  /** SIGNATURE vendors: what their webhook secret looks like. */
  webhookSecretPattern?: { regex: RegExp; message: string };
  /** Where the operator gets the invite code. */
  inviteCodeHelp: string;
  /** Finishes "Copy this now and …". */
  webhookHelp: string;
  rateIdColumn: string;
  rateIdExample: string;
  rateMappingHelp: string;
};

/** Channel managers a property can be connected to. */
export const ACTIVE_PROVIDER_INFO: readonly ProviderInfo[] = [beds24Info, zimmerStackInfo];

/** Those a customer may connect to an account of their own, from their Hub. */
export const SELF_SERVICE_PROVIDER_INFO = ACTIVE_PROVIDER_INFO.filter((p) => !p.platformAccountOnly);

/** Removed channel managers: keep `{ id, displayName }` here when a provider folder is
 *  deleted, so its history still shows its name (CHANNEL_PROVIDERS_PLAN.md, "Removing a
 *  vendor"). */
export const RETIRED_PROVIDERS: readonly { id: string; displayName: string }[] = [];

function retiredInfo(id: string, displayName: string): ProviderInfo {
  return {
    id,
    displayName,
    retired: true,
    propertyIdExample: "",
    propertyIdHelp: "",
    setupFields: [],
    platformAccountOnly: false,
    inviteCodeHelp: "",
    webhookHelp: `paste it into ${displayName}`,
    rateIdColumn: "Channel rate ID",
    rateIdExample: "",
    rateMappingHelp: "",
  };
}

/** Read this vendor's setup fields out of a request body. */
export function readSetupInput(
  providerId: string,
  body: unknown
): { ok: true; setup: Record<string, string> } | { ok: false; error: string } {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const setup: Record<string, string> = {};
  for (const field of getProviderInfo(providerId).setupFields) {
    const value = source[field.key];
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return { ok: false, error: field.requiredMessage };
    setup[field.key] = text;
  }
  return { ok: true, setup };
}

/** Never throws: an id nobody knows any more is shown as a retired provider. */
export function getProviderInfo(id: string): ProviderInfo {
  const active = ACTIVE_PROVIDER_INFO.find((p) => p.id === id);
  if (active) return active;
  return retiredInfo(id, RETIRED_PROVIDERS.find((p) => p.id === id)?.displayName ?? id);
}
