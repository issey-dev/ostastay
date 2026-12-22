import type { ChannelLogSink, ParsedBooking } from "@/lib/channels/core/types";
import type { StoredCredentials } from "@/lib/channels/core/credentials";
import type { ChannelAvailabilityPlan } from "@/lib/channels/sync";

// The seam between the Hub/sync engine and any one channel manager's actual wire format.
//
// Everything upstream of this file — connection.ts, push.ts, poll.ts, ingest.ts, the Hub's
// API routes, the scheduled jobs — talks to a ChannelConnection through this interface and
// never imports a provider-specific module directly. Each vendor
// lives in its own folder, providers/<vendor>/, and is registered in providers/registry.ts;
// tests/business-rules/channel-provider-boundary.test.ts fails if anything else imports one.
//
// A connection's `provider` column (ChannelConnection.provider, already on the schema) is
// what makes the choice per-connection rather than global.

/** What a vendor can do and how it behaves. The engine and screens branch on these, never on
 *  which vendor it is (CHANNEL_PROVIDERS_PLAN.md, principle 2). */
export type ProviderCapabilities = {
  auth: "REFRESH_TOKEN" | "API_KEY";
  /** One platform credential can serve many properties (ChannelProviderAccount). */
  partnerAccount: boolean;
  /** IMMEDIATE: the push result is final. DEFERRED: push returns a reference to check later. */
  pushConfirmation: "IMMEDIATE" | "DEFERRED";
  /** PER_PLAN_AND_ROOM_TYPE: an external rate plan belongs to one room type, so each of our
   *  plans maps to one external rate per room type. */
  rateMapping: "PER_PLAN" | "PER_PLAN_AND_ROOM_TYPE";
  /** Stay rules this provider sends. */
  restrictions: readonly ("STOP_SELL" | "MIN_STAY" | "MAX_STAY" | "CLOSED_TO_ARRIVAL" | "CLOSED_TO_DEPARTURE")[];
  /** The vendor lists its rooms and rates, so mapping can offer a picker. */
  catalog: boolean;
  /** A hotel is switched on once, after checks, before pushes are accepted. */
  goLive: boolean;
  webhookAuth: "URL_TOKEN" | "SIGNATURE";
  /** Carries the hotel's own website bookings too. */
  directBookings: boolean;
  /** PULL: the vendor calls us to read availability and rates. */
  syncDirection: "PUSH" | "PULL";
  /** The vendor re-sends a booking until we confirm receipt. */
  bookingAck: boolean;
  /** UNIT: every room is its own listing. */
  inventoryModel: "ROOM_TYPE" | "UNIT";
  pricingModel: "PER_ROOM" | "PER_OCCUPANCY";
  /** A night without a price is never sent as 0. CLOSED: it is closed at the vendor, which would
   *  otherwise sell it at a price of its own. LEFT_AS_IS: nothing is sent for it. */
  unpricedNights: "CLOSED" | "LEFT_AS_IS";
  /** Bookings can include card details. Never stored either way (core/card-data.ts). */
  sendsCardData: boolean;
};

/** What a provider needs to make one call for one connection. */
export type ProviderContext = {
  connectionId: string;
  externalPropertyId: string | null;
  /** The usable token or key, as returned by authorize(). */
  auth: string;
  sink?: ChannelLogSink;
};

/** `refreshed` is present when the vendor issued new credentials, which must then be stored. */
export type AuthorizeResult = { auth: string; refreshed?: StoredCredentials };

export type AvailabilityPayload = {
  /** The exact wire-format body: provider-specific shape, opaque to every caller. */
  payload: unknown;
  roomTypeCount: number;
  nightCount: number;
};

/** How a push ended. A push that failed outright throws instead. */
export type PushOutcome =
  | { state: "CONFIRMED" }
  /** Accepted but not applied yet: `ref` is what checkPush() asks about. */
  | { state: "PENDING"; ref: string }
  /** Applied except for some values. `refused` says which, in plain words. */
  | { state: "PARTIAL"; refused: string };

export type PushCheck =
  | { state: "PENDING" }
  | { state: "LANDED" }
  | { state: "PARTIAL"; refused: string }
  | { state: "FAILED"; reason: string };

export type ProviderCatalog = {
  currency: string | null;
  roomTypes: { id: string; name: string }[];
  ratePlans: { id: string; name: string; roomTypeId: string }[];
};

/** A hotel on the vendor's side, as one of its accounts sees it. */
export type ExternalProperty = {
  id: string;
  name: string;
  currency: string | null;
  /** A test hotel: nothing sent to it reaches a real channel. */
  sandbox: boolean;
};

export type ProviderReadiness = {
  live: boolean;
  /** Every check passed, so the hotel can be switched on. */
  ready: boolean;
  /** In the vendor's own words. `action` is what to do about a check that did not pass. */
  checks: { id: string; passed: boolean; summary: string; action: string | null }[];
};

export interface ChannelProvider {
  /** Stored on ChannelConnection.provider. Must match a PROVIDERS entry in registry.ts. */
  readonly id: string;
  readonly displayName: string;
  /** True for a stand-in whose vendor code was removed: history displays, actions refuse. */
  readonly retired: boolean;
  readonly capabilities: ProviderCapabilities;
  /** Short UI hint for what a rate-plan mapping's external id actually means to this provider. */
  readonly rateIdLabel: string;

  // --- Auth ---
  /** Turn what the operator typed (the fields in info.ts `setupFields`) into credentials to
   *  store, proving they work. Throws when the vendor refuses them. */
  connect(input: Record<string, string>, sink?: ChannelLogSink): Promise<StoredCredentials>;
  /** A token or key usable right now, renewing it first when needed. */
  authorize(creds: StoredCredentials, sink?: ChannelLogSink): Promise<AuthorizeResult>;
  /** Prove the credentials still work with a real call. Throws when they do not. */
  checkCredentials(creds: StoredCredentials, sink?: ChannelLogSink): Promise<AuthorizeResult>;
  /** Null for credentials that do not lapse from disuse. */
  credentialHealth(lastRefreshedAt: Date | null | undefined): CredentialHealth | null;
  /** Turn a thrown error into a short operator-readable reason. Never echoes raw response bodies. */
  toConnectionError(e: unknown): string;

  /** Required when capabilities.partnerAccount: every hotel these credentials reach. */
  listProperties?(creds: StoredCredentials, sink?: ChannelLogSink): Promise<ExternalProperty[]>;

  // --- Outbound: availability + rates ---
  /** Build the exact body this provider expects from a provider-agnostic availability plan. */
  buildAvailabilityPayload(plan: ChannelAvailabilityPlan): AvailabilityPayload;
  push(payload: unknown, ctx: ProviderContext): Promise<PushOutcome>;
  /** Required when capabilities.pushConfirmation is DEFERRED. */
  checkPush?(ref: string, ctx: ProviderContext): Promise<PushCheck>;
  /** Is this a usable value for a rate plan's external-id mapping (some vendors only take a slot number)? */
  isValidRateId(value: string): boolean;

  /** Required when capabilities.catalog: the vendor's rooms and rates, to pick from when mapping. */
  fetchCatalog?(ctx: ProviderContext): Promise<ProviderCatalog>;

  /** Required when capabilities.goLive. */
  goLive?: {
    readiness(ctx: ProviderContext): Promise<ProviderReadiness>;
    /** Send this payload's prices and closings for the vendor to hold until go-live. `refused`
     *  says what it would not take. */
    sendAhead(payload: unknown, ctx: ProviderContext): Promise<{ refused: string | null }>;
    /** Throws when the vendor refuses. Harmless when already live. */
    switchOn(ctx: ProviderContext): Promise<void>;
  };

  // --- Inbound: bookings ---
  fetchRecentBookings(since: Date, ctx: ProviderContext): Promise<unknown>;
  /** Pull the booking list out of whatever envelope this provider's webhook/poll response uses. */
  extractBookings(payload: unknown): unknown[];
  parseBooking(raw: unknown): ParsedBooking;
  isCancelledStatus(status: string | null): boolean;
  /** Required when capabilities.bookingAck: tell the vendor this raw booking is safely stored. */
  acknowledgeBooking?(raw: unknown, ctx: ProviderContext): Promise<void>;

  // --- Requests the vendor signs ---
  /** Required for SIGNATURE webhooks and for PULL. Must also refuse an old request replayed. */
  verifySignature?(headers: Headers, rawBody: string, secret: string): boolean;
  /** Required for SIGNATURE webhooks: the external property id a webhook body is about. */
  webhookPropertyId?(body: unknown): string | null;

  // --- PULL vendors: they read availability and rates from us (push() is never called) ---
  /** What the vendor asks for: nights from `from` up to, not including, `to` (local midnights). */
  parseAriRequest?(rawBody: string): { externalPropertyId: string; from: Date; to: Date } | null;
  renderAriResponse?(plan: ChannelAvailabilityPlan): { contentType: string; body: string };
}

/** For credentials that die when unused. */
export type CredentialHealth = {
  /** How long the vendor keeps unused credentials alive. */
  idleDays: number;
  /** Null before the first use. Negative once the window has passed. */
  expiresInDays: number | null;
  /** Use them now, well inside the window. */
  needsKeepAlive: boolean;
};
