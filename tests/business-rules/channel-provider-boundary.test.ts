import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { getProvider, isConnectableProvider, PROVIDERS } from "@/lib/channels/providers/registry";
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info";
import { RETIRED_MESSAGE } from "@/lib/channels/providers/retired";

// The engine, routes and screens must never depend on one channel manager's code
// (.agents/docs/CHANNEL_PROVIDERS_PLAN.md, principles 1 and 4). Enforced here, not by memory.

const SRC = path.resolve(__dirname, "../../src");
const PROVIDERS_DIR = path.join(SRC, "lib/channels/providers");
const vendors = readdirSync(PROVIDERS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ name: f.replaceAll("\\", "/"), text: readFileSync(path.join(SRC, f), "utf8") }));

describe("channel provider boundary", () => {
  it("only the provider registries import a vendor's folder", () => {
    expect(vendors).toContain("zimmerstack");
    const allowed = new Set(["lib/channels/providers/registry.ts", "lib/channels/providers/info.ts"]);
    const importsVendor = new RegExp(`(?:from|import\\()\\s*["'][^"']*(?:providers/|\\./)(?:${vendors.join("|")})(?:/[^"']*)?["']`);
    const offenders = files
      .filter((f) => !allowed.has(f.name) && !vendors.some((v) => f.name.startsWith(`lib/channels/providers/${v}/`)))
      .filter((f) => importsVendor.test(f.text))
      .map((f) => f.name);
    expect(offenders).toEqual([]);
  });

  it("nothing outside a vendor's folder names a provider id", () => {
    const literal = new RegExp(`["'\`](?:${PROVIDERS.map((p) => p.id).join("|")})["'\`]`);
    const offenders = files
      .filter((f) => !vendors.some((v) => f.name.startsWith(`lib/channels/providers/${v}/`)))
      .filter((f) => literal.test(f.text))
      .map((f) => f.name);
    expect(offenders).toEqual([]);
  });

  it("every registered provider has its wording, and the reverse", () => {
    expect(ACTIVE_PROVIDER_INFO.map((i) => i.id).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
  });
});

describe("a channel manager that is no longer supported", () => {
  it("Beds24 keeps its name and cannot be connected", () => {
    expect(getProviderInfo("BEDS24")).toMatchObject({ displayName: "Beds24", retired: true });
    expect(isConnectableProvider("BEDS24")).toBe(false);
  });

  const gone = getProvider("OLDCM");

  it("still displays, and cannot be connected", () => {
    expect(gone.retired).toBe(true);
    expect(gone.displayName).toBe("OLDCM");
    expect(getProviderInfo("OLDCM").retired).toBe(true);
    expect(isConnectableProvider("OLDCM")).toBe(false);
    expect(gone.credentialHealth(null)).toBeNull();
  });

  it("refuses every action", async () => {
    const ctx = { connectionId: "c", externalPropertyId: null, auth: "x" };
    await expect(gone.connect({})).rejects.toThrow(RETIRED_MESSAGE);
    await expect(gone.authorize({})).rejects.toThrow(RETIRED_MESSAGE);
    await expect(gone.checkCredentials({})).rejects.toThrow(RETIRED_MESSAGE);
    await expect(gone.push({}, ctx)).rejects.toThrow(RETIRED_MESSAGE);
    await expect(gone.fetchRecentBookings(new Date(), ctx)).rejects.toThrow(RETIRED_MESSAGE);
    expect(() => gone.parseBooking({})).toThrow(RETIRED_MESSAGE);
  });

  it("still reads a stored cancellation, so it never counts as holding a room", () => {
    expect(gone.isCancelledStatus("Cancelled")).toBe(true);
    expect(gone.isCancelledStatus("canceled")).toBe(true);
    expect(gone.isCancelledStatus("confirmed")).toBe(false);
    expect(gone.isCancelledStatus(null)).toBe(false);
  });
});
