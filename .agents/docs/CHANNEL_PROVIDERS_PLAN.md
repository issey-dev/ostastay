# Channel Providers Plan: ZimmerStack now, any channel manager later

Status: **Phase 0 released** in 9.13.0 (merged to `master`): pending
inbound bookings and pending channel changes hold rooms in what is pushed (`sync.ts`); immediate
push only on real changes; card data stripped (`core/card-data.ts`, `cardSupplied`, scrub script);
safe auto-cancel vs flag (`inbound/reconcile.ts`, `pendingAction`), reservation-page
`ChannelReviewPanel`, edit-form prefill, notifications `CHANNEL_BOOKING_CANCELLED` /
`CHANNEL_BOOKING_REVIEW`, desk guide section. **Phase 1 merged** 2026-12-22 (PR 109, no version bump). **Phase 2
merged** 2026-12-22 (PR 110). **Phase 3 built** on `feat/channel-providers` (2026-12-22, not
yet merged): see "Phase 3 as built". **Phase 4 built** on the same branch against their documented
API; the run against the real sandbox still needs a test key: see "Phase 4 as built". **Phase 5
built** on the same branch: see "Phase 5 as built". Phase 6: see its runbook; waits for the merge. All owner questions
answered 2026-11-23. Written 2026-11-23 against master @ 4200eb68 (v9.10.0).

## Goal

Let each property choose its channel manager. ZimmerStack is added as the second, cheaper
option. **Beds24 stays alongside it** (owner, 2026-12-22, replacing the 2026-11-23 note that it
might be dropped). A vendor must still be as easy to remove as to add (see "Removing a vendor"). A third (or fourth) vendor must be **one new provider folder plus a
registry line**, with no edits to the sync engine, jobs, routes or screens.

## Principles

1. **The engine is vendor-blind.** `sync.ts`, `push.ts`, `poll.ts`, `ingest.ts`, `convert.ts`,
   jobs, API routes and UI talk to a provider only through `ChannelProvider` and the registry.
   No file outside `src/lib/channels/providers/<vendor>/` imports a vendor module.
2. **Vendors differ by declared capabilities, not by `if (provider === "X")`.** Each provider
   states how it authenticates, how pushes are confirmed, how rates are mapped, etc. The
   engine and screens branch on capabilities.
3. **One contract test suite every provider must pass.** That suite is what makes the next
   vendor safe to add.
4. **The boundary is enforced by a test, not by memory.** A test fails if any file outside
   `src/lib/channels/providers/<vendor>/` imports a vendor module, or if engine code compares
   `provider.id` / `connection.provider` to a literal vendor name.
5. **A deliberately awkward fake vendor lives in the tests** (API key, DEFERRED pushes,
   per-room-type rates, booking ack, PULL sync, per-occupancy prices, card data in bookings). The
   engine must work with Beds24, ZimmerStack AND the fake. If it does, vendor 3 will plug in.
6. **Card details are never stored**, whatever a vendor sends (DECISIONS.md).
7. **Existing rules stay the same for every vendor:** D-7 (publish real inventory, never
   overbook headroom, stop-sale = close), idempotent ingest, raw payload always kept,
   credentials encrypted and never logged.

## What exists today (good foundation)

- `ChannelProvider` interface (`src/lib/channels/provider.ts`) and registry
  (`providers/registry.ts`); `ChannelConnection.provider` column (default `"BEDS24"`).
- Vendor-neutral availability plan (`computeChannelAvailability` in `sync.ts`), the
  provider builds its own wire payload from it.
- Push, poll, ingest, convert and the webhook route already resolve the provider via
  `getProvider()`.

## Where the seam was Beds24-shaped

B, G and H were closed in Phase 1; A, C, D and E in Phase 2. F and the partner-account screens (I)
are Phases 4 and 5.

| # | Assumption | Where | Why it blocks other vendors |
|---|---|---|---|
| A | Auth = invite code → refresh token → short-lived access token | `provider.ts` auth methods; `refreshToken`/`accessToken` columns; `getValidAccessToken`; keep-alive job | ZimmerStack uses a fixed API key; nothing to refresh or keep alive |
| B | "Has credentials" = `refreshToken != null` | `push.ts`, `poll.ts` (`pollAllConnections`) | An API-key connection looks unconnected and is skipped |
| C | Push succeeds or throws on the spot | `pushAvailability(): Promise<void>` | ZimmerStack returns 202 + batch id; values can be refused later ("sent is not held") |
| D | Rate id = a slot number 1–16, one per rate plan | `isValidRateId`, `ChannelRatePlanMap` (unique `ratePlanId`) | A ZimmerStack rate plan belongs to ONE room type, so one of our plans maps to N external plans |
| E | Prices travel inside the availability payload | `payload.ts` | ZimmerStack has separate availability / rates / restrictions writes (fine: provider can make several calls, but results must be per call) |
| F | Webhook auth = secret in URL, one URL per connection | `api/channels/webhook/[token]` | ZimmerStack signs bodies (HMAC); a partner key has ONE endpoint for all hotels, routed by property id in the body |
| G | Shared types/errors live in the Beds24 client | `ChannelLogSink`, `RateLimitInfo`, `ChannelAuthError`, `ChannelApiError` imported from `beds24.ts` by `provider.ts`, `connection.ts`, 4 API routes; `daysUntilRefreshTokenExpiry` imported by `hub-overview.ts` | Vendor module leaks into engine and routes |
| H | Defaults bake Beds24 in | `ingestBooking` defaults `parse = parseBeds24Booking`; "Beds24" in user-facing strings in `push.ts`/`poll.ts` and 15 `.tsx` files (≈104 mentions) | Wrong parser silently used; UI says Beds24 for a ZimmerStack property |
| I | Platform ("master") account = per-connection tokens | `managedBy: "OSTA"` | A partner/company key is ONE credential covering many properties |

## Gaps that affect EVERY vendor (fix first: Phase 0)

1. **Unconverted inbound bookings don't reduce pushed availability.** `perNightTypeAvailability`
   counts reservations only. An inbound booking sitting in `RECEIVED` (unmapped room, no default
   rate plan, convert job not yet run) is invisible to the next push, and because pushes are
   **absolute counts**, the push re-opens the sold room → double booking. ZimmerStack's docs
   call this out explicitly for website bookings, but it applies to Beds24 too.
   *Fix:* the availability plan subtracts live (non-cancelled) `ChannelInboundBooking` rows with
   status `RECEIVED` for mapped room types. Inbound ingest triggers `pushPropertyNow()`.
2. **Changes after conversion are not applied to the reservation.** Once a booking is
   `CONVERTED`, a later cancellation or date change updates only the inbound row. The
   Reservation keeps holding (or not holding) the room.
   *Fix (owner decided 2026-11-23, DECISIONS.md "Channel bookings changed or cancelled after
   they became a reservation"):* auto-cancel through the normal cancellation path only when
   safe (not checked in, nothing on the folio, not edited by staff since arrival, no linked
   Spa/Excursion/Transfer); otherwise flag. Date/room/other changes are always flagged with an
   old-vs-new view and a one-click "Apply". Notify on every cancellation or change.
   Needs: a "staff edited since channel arrival" marker on the reservation, a pending-change
   record on `ChannelInboundBooking`, and a desk screen/notification to review and apply.

## Target design

### Folder layout

```
src/lib/channels/
  core/                      ← vendor-neutral (moved out of beds24.ts)
    types.ts                 ChannelLogSink, RateLimitInfo, ProviderContext
    errors.ts                ChannelAuthError, ChannelApiError, ChannelRefusedError
  provider.ts                the interface below
  providers/
    registry.ts
    beds24/   index.ts client.ts payload.ts parse.ts       (today's files, moved)
    zimmerstack/ index.ts client.ts payload.ts parse.ts webhook.ts catalog.ts
  ...engine files unchanged in role
tests/channels/provider-contract(.test).ts  ← runs against every registered provider
```

### Interface (sketch)

```ts
export type ProviderCapabilities = {
  auth: "REFRESH_TOKEN" | "API_KEY";
  /** One platform credential can serve many properties (Beds24 master account, ZimmerStack company key). */
  partnerAccount: boolean;
  /** IMMEDIATE: push result is final. DEFERRED: push returns a reference that must be checked later. */
  pushConfirmation: "IMMEDIATE" | "DEFERRED";
  /** How our rate plans map to the vendor's prices. */
  rateMapping: "PER_PLAN" | "PER_PLAN_AND_ROOM_TYPE";
  /** Stay rules the vendor can carry beyond stop-sale. */
  restrictions: ("STOP_SELL" | "MIN_STAY" | "MAX_STAY" | "CLOSED_TO_ARRIVAL" | "CLOSED_TO_DEPARTURE")[];
  /** Vendor exposes room types / rate plans to pick from in the mapping screen. */
  catalog: boolean;
  webhookAuth: "URL_TOKEN" | "SIGNATURE";
  /** Separate feed for the hotel's own website bookings (ZimmerStack direct.booking.*). */
  directBookings: boolean;

  // --- Declared now for vendors 3+, even though Beds24 and ZimmerStack don't need them ---
  /** PUSH: we send ARI to the vendor (Beds24, ZimmerStack). PULL: the vendor calls US to read
   *  ARI (e.g. SiteMinder pmsXchange-style XML). PULL is served by the engine from the same
   *  ChannelAvailabilityPlan, through a per-provider inbound ARI endpoint. */
  syncDirection: "PUSH" | "PULL";
  /** Vendor re-delivers a booking until we confirm receipt (e.g. Channex booking revisions). */
  bookingAck: boolean;
  /** ROOM_TYPE: counts per room type (hotels). UNIT: each room is its own listing (holiday-rental
   *  vendors). UNIT providers receive per-room availability, built by the engine, not the provider. */
  inventoryModel: "ROOM_TYPE" | "UNIT";
  /** PER_ROOM: one price per night. PER_OCCUPANCY: a price per adult count (1, 2, 3 ...). */
  pricingModel: "PER_ROOM" | "PER_OCCUPANCY";
  /** The vendor can include payment-card details in bookings. They are NEVER stored (see
   *  DECISIONS.md "Channel bookings never store card details"); parseBooking strips them. */
  sendsCardData: boolean;
};

export interface ChannelProvider {
  readonly id: string;              // stored in ChannelConnection.provider
  readonly displayName: string;     // every UI string uses this, never "Beds24"
  readonly capabilities: ProviderCapabilities;
  /** Drives the Connect form: which fields to ask for, labels, help text, secret or not. */
  readonly setupFields: SetupField[];
  readonly rateIdLabel: string;

  // Auth: one entry point regardless of scheme
  connect(input: Record<string, string>, ctx: ProviderContext): Promise<StoredCredentials>;
  getAuthHeader(creds: StoredCredentials, ctx: ProviderContext): Promise<{ header: string; refreshed?: StoredCredentials }>;
  credentialHealth?(creds: StoredCredentials): { expiresInDays: number | null; needsKeepAlive: boolean };
  toConnectionError(e: unknown): string;

  // Outbound
  buildPush(plan: ChannelAvailabilityPlan): ProviderPushPayload;   // may contain several requests
  push(payload: ProviderPushPayload, ctx: ProviderContext): Promise<PushOutcome>;
  checkPush?(ref: string, ctx: ProviderContext): Promise<PushCheck>; // required when DEFERRED
  isValidRateId(value: string): boolean;

  // Catalog (optional)
  fetchCatalog?(ctx: ProviderContext): Promise<{ roomTypes: ExtRoomType[]; ratePlans: ExtRatePlan[] }>;

  // Inbound
  fetchRecentBookings(since: Date, ctx: ProviderContext): Promise<unknown>;
  extractBookings(payload: unknown): unknown[];
  parseBooking(raw: unknown): ParsedBooking;     // ParsedBooking gains externalRatePlanId, kind, version
  isCancelledStatus(status: string | null): boolean;
  verifyWebhook?(headers: Headers, rawBody: string, secret: string): boolean; // SIGNATURE providers
  webhookPropertyId?(body: unknown): string | null; // partner-account routing
  /** Required when capabilities.bookingAck: confirm receipt AFTER the booking is stored. */
  acknowledgeBooking?(externalBookingId: string, ctx: ProviderContext): Promise<void>;

  // PULL providers (vendor calls us)
  /** Parse the vendor's ARI read request into a window + room types; the engine computes the plan. */
  parseAriRequest?(headers: Headers, rawBody: string): { externalPropertyId: string; from: Date; to: Date } | null;
  /** Render the engine's plan in the vendor's response format. */
  renderAriResponse?(plan: ChannelAvailabilityPlan): { contentType: string; body: string };
}

type PushOutcome =
  | { state: "CONFIRMED" }
  | { state: "PENDING"; ref: string }                    // DEFERRED providers
  | { state: "PARTIAL"; refused: RefusedValue[] };       // some cells rejected
```

`ProviderContext` carries the log sink, the connection id and the external property id, so a
partner-account provider can add its property header (ZimmerStack `X-ZS-Property`).

### Schema changes (one migration)

- `ChannelConnection`
  - `credentials String?`: encrypted JSON blob (`{ refreshToken, accessToken, expiresAt }` or
    `{ apiKey }`), owned by the provider. Migrate existing token columns into it, then drop
    them in a later migration (keep both for one release).
  - `webhookSecret String?` (encrypted) for SIGNATURE providers.
  - `accountId String?` → `ChannelProviderAccount` when the connection uses a platform account.
- **New `ChannelProviderAccount`**: `provider`, `name`, encrypted `credentials`, encrypted
  `webhookSecret`, rate-limit fields. Holds the Uppsolut ZimmerStack company key (and could
  later hold the Beds24 master account). `managedBy: "OSTA"` connections point at it.
- `ChannelRatePlanMap`: add nullable `roomTypeId`; unique becomes `(linkId, ratePlanId, roomTypeId)`.
  `PER_PLAN` providers leave it null (today's behaviour).
- **New `ChannelPushBatch`**: `connectionId`, `providerRef`, `state` (PENDING/LANDED/PARTIAL/FAILED),
  `refusedSummary`, `sentAt`, `checkedAt`. Lets the Hub show "Synced" only when it is.
- `ChannelInboundBooking`: add `kind` (`OTA` | `DIRECT`), `externalRatePlanId`, `externalVersion Int?`
  (ignore an older version arriving after a newer one), `cardSupplied Boolean @default(false)`.
- `rawPayload` is stored "never redacted" today (schema comment). Under the no-card-data rule it
  must pass through a provider `stripCardData(raw)` before storage. **Phase 0 check:** confirm
  whether Beds24 booking payloads already carry card fields; if they do, strip them and scrub
  existing rows in a migration.
- Replace every `refreshToken != null` check with `hasCredentials(connection)`.

### Phase 2 as built

Where it differs from the sketch above, this is what the code does.

- **Auth:** `connect(input)`, `authorize(creds)`, `checkCredentials(creds)`, `credentialHealth()`.
  The engine calls `getProviderContext(connectionId)` (`connection.ts`), which returns the usable
  key plus the log sink and external property id for every provider call.
- **Credentials** are read and written only in `core/credentials.ts`. The migration cannot move
  the old tokens (they are encrypted with a key SQL does not have), so a connection is moved the
  next time its token is renewed. `refreshToken` / `accessToken` / `accessTokenExpiresAt` are still
  written for one release. **Before dropping them**, check on production that no row has
  `credentials IS NULL AND "refreshToken" IS NOT NULL`. After a rollback in which someone
  re-authorized, clear `credentials` on that connection before rolling forward again.
- **Renewed credentials are saved only if the stored ones have not changed meanwhile**
  (`recordOutcome`), so a renewal can never undo a re-authorize.
- **Pushes:** `CONFIRMED` leaves no row. `PENDING` and `PARTIAL` are kept in `ChannelPushBatch`; the
  `channel-push-check` job asks again each run and gives up after 24 hours. `PushResult` gained
  `SENT` and `PARTIAL`. Showing batches in the Hub is Phase 5.
- **Rate maps:** unique on `(ratePlanId, roomTypeId)`, created `NULLS NOT DISTINCT` by hand in the
  migration because Prisma cannot express it. The per-room-type mapping screen is Phase 5.
- **Inbound:** an older `externalVersion` is ignored (`STALE`). A mapped `externalRatePlanId` picks
  the rate plan; the meal plan still comes from the link's defaults.
- **Setup fields** are in `providers/info.ts` (`setupFields`) and read by the API routes; the
  connect forms still draw the invite-code field themselves until Phase 5.
- **Left for the phase that uses them:** rate-limit columns on `ChannelProviderAccount` and
  `verifyWebhook` / `webhookPropertyId` / `fetchCatalog` (4), `acknowledgeBooking` and the PULL methods (3).

### Phase 3 as built

- **Contract suite:** `tests/channels/provider-contract.ts` is the rules, `provider-contract.test.ts`
  the fixtures. It fails if a registered provider has no fixtures.
- **Fake vendor:** `tests/channels/fake-provider.ts`, in two variants because a vendor either takes
  pushes or reads from us: `FAKEPUSH` and `FAKEPULL`. `fake-provider-engine.test.ts` runs both through
  the real engine and routes.
- **Receiving:** webhook and poll both go through `inbound/receive.ts`, which confirms a booking to a
  `bookingAck` vendor only after it is stored. `acknowledgeBooking` gets the raw booking, since some
  vendors confirm a revision id rather than the booking id.
- **Signed requests (pulled forward from Phase 4):** `/api/channels/webhook/p/[providerId]` and
  `/api/channels/ari/p/[providerId]`. `inbound/signed-request.ts` picks the connection: the property id
  only says whose secrets to try, the signature decides. If it fits two connections (same id typed
  twice on one platform account) the request is refused. Phase 5 should stop that at connect time.
- **PULL:** same rules as a push (sharing must be on, never an empty answer). `push()` is never called.
- **PER_OCCUPANCY:** `ChannelNight.occupancyPrices`, by number of adults, as Night Audit charges.
  Child prices are not sent.
- **UNIT:** `ChannelRoomTypePlan.units` (`units.ts`), never more open rooms than the room type has
  left. There is no table yet mapping one room to one listing id: add it with the first UNIT vendor.

### Phase 4 as built

Read from https://docs.zimmerstack.com/llms-full.txt on 2026-12-22. Tests:
`tests/channels/zimmerstack.test.ts` (their API is a stand-in) and the contract suite.

- **Writes per push, in this order:** room counts, closings, prices, openings, each with its own
  batch. Closings go alone because ZimmerStack accepts a request that only closes even while it has
  paused the hotel's other updates. Openings follow the prices, and are skipped for a plan whose
  price was refused on the spot. The push has landed when all have. `ChannelPushBatch.providerRef` holds the batch ids and early refusals.
- **One bad value fails a whole request there,** so a refused request is halved by room type or rate
  plan until the bad one stands alone and is reported; the rest goes out.
- **Bookings with several rooms:** each room is its own `ChannelInboundBooking` ("id", "id#2", ...) and
  its own reservation (`ParsedBooking.group`). A room dropped by a later change is cancelled under
  the usual rule (`reconcile.ts`).
- **One push at a time per link** (`push.ts`, every vendor): an older push held up by a throttle could
  otherwise land last and put a sold room back on sale. In memory: revisit if the app ever runs as
  more than one process.
- **Events ignored:** the portal's "Test" booking (it has no `sequence`), `api.booking.*`, and the
  `channel.sync.*` / `channel.drift.*` alerts, which nothing shows yet.
- **Backup check** reads both `/channel-bookings` and `/direct-bookings`; the key needs
  `channel-bookings:read` and `direct-bookings:read`, or the poll fails and says so.
- **Phase 5 needs:** a picker from `fetchCatalog()`; go-live (`GET /readiness`, `POST /go-live`, and
  prices sent ahead with `X-ZS-Before-Go-Live`, which `push()` does not send).
- **Unpriced nights are closed, per rate plan** (owner, 2026-12-22; `capabilities.unpricedNights`),
  because ZimmerStack would sell them at the rate plan's standing price. Beds24 is unchanged.
- **Nights whose price is refused are closed too** (found in the sandbox): left open they sell at
  whatever price ZimmerStack had before. It refuses a price under a tenth or over ten times the rate
  plan's standing price (`defaultRate`), so **standing prices must be realistic before a hotel is
  mapped.** Those nights close in the same push. A price a channel refuses later closes at the next
  push, when ZimmerStack answers that it is held.

### Sandbox run (2026-12-22)

Our real code against ZimmerStack's sandbox hotel, with a property test key: saving the key,
connecting, the catalog, a 365-night push (about 22 s), closing and reopening nights, OTA and website
bookings by the backup check, a change, cancellations, and a channel refusing prices. It led to three
fixes: closing nights whose price is refused, a false overbooking alert (every channel manager), and
reading a push as refused while its values were still on their way.

Not run there: real webhook deliveries (they need a public address), going live (the sandbox hotel
is always live), and a company key covering several hotels.

### Phase 5 as built

Tests: `tests/channels/platform-account.test.ts`. Screens checked in a browser against a stand-in for
ZimmerStack's API, not the real one.

- **What a vendor declares** (`ProviderInfo`): `addonModule` (the add-on it needs) and
  `platformAccountOnly` (runs on Uppsolut's account, never connected by a customer). Nothing outside
  its folder names ZimmerStack, except the add-on key in `src/lib/modules.ts`.
- **Licence** (`licence.ts`): checked when connecting, pushing, polling, answering a PULL request,
  reading the catalog and going live. **Webhook bookings are still stored while the add-on is off**
  (this changes the first plan, which blocked them): the guest has already booked, so dropping the
  booking would only hide it. The Osta console says "Blocked by licence"; the customer's Hub says
  "Paused" and that channels keep selling what they last had.
- **Uppsolut's account** (`accounts.ts`, card on the Osta Channel Manager page): one per vendor. Key
  and webhook secret are write-only. A new key that cannot reach a hotel already connected is refused.
- **Connecting:** the hotel is picked from the account's own list. Refused: a hotel another
  connection uses (checked under a row lock on the account) and a hotel in another currency than the
  property.
- **The customer's Hub** cannot change the hotel id, re-authorize, make a webhook URL or disconnect a
  connection on Uppsolut's account. The hotel id matters most: Uppsolut's key opens every customer's.
- **Mapping:** rooms and rates are picked from `fetchCatalog()`; ids can be typed if it fails. Matching
  a room type to another room forgets its rate matches, which belonged to the first room.
- **Go-live** (`go-live.ts`, card on Mapping > Sharing): their checks, "Send a year of prices"
  (stored there, not published), "Go live" (switches on, turns sharing on, sends everything). The
  Share switch is refused until then.
- **Left out:** adding a hotel with `POST /properties`. It starts a monthly charge and their partner
  portal has the same form. The `channel.sync.*` / `channel.drift.*` alerts are still not shown.

### Engine changes

- **Push:** `push()` returns an outcome. DEFERRED results write a `ChannelPushBatch`; a new
  `channel-push-check` job (or the next push) calls `checkPush()` no more often than the vendor
  allows (ZimmerStack: 15 s), and marks the batch / connection health.
- **Restrictions:** extend `ChannelNight` with `minStay`, `maxStay`, `closedToArrival`,
  `closedToDeparture` only when the app holds those rules. Each provider sends what its
  `capabilities.restrictions` lists and ignores the rest (logged once).
- **Webhooks:** keep `/api/channels/webhook/[token]` (URL_TOKEN providers). Add
  `/api/channels/webhook/p/[providerId]` for SIGNATURE + partner-account providers: verify the
  signature with the account's secret, resolve the connection by `webhookPropertyId()`,
  dedupe on the event id, then the same `ingestBookings()`. Respond 2xx fast (ZimmerStack: ≤10 s),
  queue heavy work if needed.
- **Ingest:** remove the Beds24 parser default, `parse` becomes required. Direct bookings use
  the same pipeline with `kind = DIRECT`. When `externalRatePlanId` maps to one of our plans
  (and its meal plan), conversion uses it instead of the link's default rate plan.
- **Keep-alive job:** runs only for providers whose `credentialHealth` reports `needsKeepAlive`.
- **UI:** every "Beds24" string becomes `provider.displayName`. The Connect form renders
  `setupFields`. The mapping screen shows a picker from `fetchCatalog()` when available,
  otherwise free text validated by `isValidRateId`. Rate mapping shows one row per room type
  when `rateMapping = PER_PLAN_AND_ROOM_TYPE`. Rate-limit wording comes from the provider.
- **Licensing (owner, 2026-11-23):** a provider may declare `addonModule` (ZimmerStack:
  `"CHANNEL_ZIMMERSTACK"`). When set, the enterprise needs that `EnterpriseAddonAccess` row
  enabled (Osta switches it, same as Spa/Excursions/Transportation). Checked in ONE helper,
  `assertProviderLicensed(enterpriseId, provider)`, called at connect, push and poll (not
  webhook ingest, see "Phase 5 as built"); the provider is hidden from pickers without it. Add-on off = connection kept but
  paused and shown as "blocked by licence". `assertChannelCapacity` caps still apply. A third
  vendor that is sold separately just declares its own `addonModule`.

## Phases

Phases 0 to 2 shipped one by one. **From Phase 3 on, every phase is committed to the same branch and
pull request (`feat/channel-providers`), merged once the whole setup is finished** (owner,
2026-12-22). Tests green after each phase, no behaviour change for Beds24 unless stated.

| Phase | Work | Done when |
|---|---|---|
| **0. Shared safety fixes** | Inbound `RECEIVED` bookings reduce pushed availability (in `sync.ts` only, not the shared `availability.ts` the desk uses); ingest triggers immediate push; safe auto-cancel vs flag, changes flagged with one-click Apply | Tests: a received-but-unconverted booking lowers the pushed count and nothing the desk sees changes; a safe cancellation cancels the reservation; each unsafe condition (checked in, folio posting, staff edit, linked add-on) flags instead; a date change is flagged, never applied |
| **1. Clean the seam (built)** | Move shared types/errors to `core/`; Beds24 files into `providers/beds24/`; remove direct Beds24 imports from routes and `hub-overview.ts`; `hasCredentials()`; required `parse`; UI strings via `displayName`; drop the `"BEDS24"` schema default and `DEFAULT_PROVIDER_ID`; retired registry entries so `getProvider()` never throws for history | `grep -r "channels/beds24" src` hits only `providers/beds24/`; all existing tests pass unchanged |
| **2. Widen the interface + schema (built)** | Capabilities, `connect`/`getAuthHeader`, `PushOutcome`, `credentials` blob, `ChannelProviderAccount`, `ChannelPushBatch`, per-room-type rate maps, inbound `kind`/`version`; Beds24 adapted to it | Beds24 sandbox/fixture tests pass; data migration keeps existing connections working |
| **3. Provider contract test suite + fake vendor + boundary test (built)** | (a) One suite run against every registered provider with fixtures: payload never sends unpriced nights as 0, closed nights close, excluded room types absent, parse round-trips, cancellation words, webhook verify rejects tampered/old bodies, credentials never in logs, card fields never survive `parseBooking` or `rawPayload`. (b) `tests/channels/fake-provider.ts`: the awkward fake (principle 5), registered only in tests, run through push, poll, webhook, ack and PULL paths end to end. (c) Boundary test (principle 4; built in Phase 1, `tests/business-rules/channel-provider-boundary.test.ts`). Engine gains the generic pieces the fake needs: ack after store, PULL ARI endpoint `/api/channels/ari/p/[providerId]`, per-unit and per-occupancy plan shapes | Beds24 and the fake both pass; boundary test green; suite is the gate for ZimmerStack |
| **4. ZimmerStack provider (built; sandbox run waits for a test key)** | Client (Bearer key, `X-ZS-Property`, idempotency keys, pacing, `RateLimit` headers), payloads for availability/rates/restrictions with ranges + 1,000-update cap, batch check, catalog, OTA + direct webhooks (Standard Webhooks HMAC, 5-min window, dedupe on id, version order), poll fallback, `toConnectionError` for its error codes (`RATE_OUT_OF_BAND`, `SCOPE_MISSING`, ...) | Contract suite passes; end-to-end in ZimmerStack sandbox incl. simulated outage/throttle and a website booking arriving between two pushes |
| **5. Setup UI + partner account (built)** | ZimmerStack add-on switch in the Osta console licence screen (next to Spa/Excursions); provider picker in the Osta console Connect (ZimmerStack shown only when the add-on is on); Osta console screen for the ZimmerStack company key and webhook secret; optional "add hotel to ZimmerStack" via `POST /properties`; go-live readiness check shown in Hub | A property can be connected to ZimmerStack from the UI without touching the DB |
| **6. Pilot** | The current test customer (or a sandbox clone of their setup) runs on ZimmerStack; daily cross-check of OTA extranets for 2 weeks | No missed or double bookings; refused values visible in Logs |

## Phase 6: pilot runbook

The pilot runs on the live server, so the pull request must be merged and deployed first. That changes
nothing for other customers: ZimmerStack is off until its add-on is switched on.

**Before merging**
- [ ] Release: version bump, release notes and their PDF.

**Set up, on the live server**
1. [ ] ZimmerStack partner portal: make a **live company key** with `ari:read`, `ari:write`,
   `channel-bookings:read`, `direct-bookings:read`. Save it in Osta > Channel Manager.
2. [ ] Portal: add the webhook endpoint shown there, tick every `channel.booking` and
   `direct.booking` event, include guest contact. Save its signing secret in Osta.
3. [ ] Portal: add the hotel (**this starts billing**), its room types and rate plans, in the property's
   currency. Give each rate plan a **realistic standing price**: anything under a tenth or over ten
   times it is refused and the night closed.
4. [ ] Osta: switch the add-on on for the enterprise, then connect the property.
5. [ ] Hub > Mapping: match every room type and rate plan, and set the default rate plan.
6. [ ] Prices for the next 365 nights are in the price calendar.
7. [ ] The job runner runs every 15 minutes (DEPLOY.md section 7).

**Go live**
1. [ ] Connect the OTAs in ZimmerStack. Close or disconnect any other channel manager for them first.
2. [ ] Preview a month on the Inventory tab and compare it with the availability grid.
3. [ ] Send a year of prices, Check again, Go live. **Not tried on a real hotel yet:** the sandbox is
   always live.
4. [ ] Make one real booking on an OTA and one on the hotel's website, then cancel both. Each must
   arrive within a minute (webhook), become a reservation, and lower the count on the other sites.
   **First real webhook delivery.** If they only arrive with the 15-minute check, the webhook or its
   secret is wrong.

**Every day for two weeks**
- [ ] For three dates (a busy one, a stop sale, one far ahead) compare rooms and price on each OTA's
  extranet with the PMS.
- [ ] Exchange Log: no `ari.push.refused`, or each explained.
- [ ] Inbound Bookings: every OTA booking of the day is there once; none waiting; no Overbooking.

**Stop at once on** a double booking, a missed booking or a wrong price on sale: close the hotel in
ZimmerStack **first**, then switch Share off. Share off alone leaves the last rooms and prices on sale.

**Done when** two weeks pass with no missed or double booking. Then fold this plan into `DEV_LOG.md`.

## Removing a vendor

Owner, 2026-12-22: **both Beds24 and ZimmerStack are kept**; no removal is planned. A vendor must
still be as easy to remove as to add, and Beds24 gets no new investment (owner, 2026-11-23).

**Design rules that make removal cheap**

- **No vendor is the default** (since Phase 1). `ChannelConnection.provider` has no default and
  `createConnection` requires one: the provider is always chosen explicitly. The connect forms
  send the only active vendor until the picker arrives in Phase 5. Otherwise removing Beds24 silently changes what "no choice" means.
- **No vendor-named columns or tables.** Credentials move into the `credentials` blob (Phase 2);
  rate-limit fields stay generic. Nothing in the schema says Beds24 except stored data values.
- **History survives the vendor.** Sync logs and inbound bookings of a removed vendor must still
  display. The registry keeps a **retired entry** (`{ id, displayName, retired: true }`, no code
  behind it, `RETIRED_PROVIDERS` in `providers/info.ts`); `getProvider()` returns a stand-in for
  display and every action refuses with "This channel manager is no longer supported". An
  unknown id is treated the same way; `getProvider()` never throws.
- **Vendor text lives with the vendor.** UI labels, help text and error wording come from the
  provider. The docs portal pages that name Beds24 (6 files under `src/app/docs`) become a page per
  vendor, so dropping one is dropping its page.
- **Beds24 work is maintenance only:** keep it working and safe (Phase 0 fixes, Phase 1 move,
  Phase 2 adapt to the new interface, the card-data check). No new Beds24 features, no Beds24
  certification or polish.

**Checklist: removing a vendor**

1. Move every connection on it to another vendor (or disconnect) and confirm none are live.
2. Replace its registry entry with a retired entry; delete `providers/<vendor>/` and its tests
   and fixtures.
3. Delete its docs page and its `addonModule` (if any).
4. The boundary test (principle 4) proves nothing else referenced it: if the build and tests
   pass, it is gone.

## Checklist: adding the third vendor later

0. Before any code, check the vendor against the capability list: sync direction (push or
   pull), booking ack, inventory and pricing model, card data, webhook auth, and whether it needs
   **certification** (SiteMinder, STAAH and most large vendors do; allow weeks to months). A
   difference the list does not cover means widening the interface first, in its own PR,
   proven with the fake vendor.
1. Create `providers/<vendor>/` implementing `ChannelProvider`; declare honest capabilities.
2. Write its fixtures in `tests/channels/provider-contract.test.ts` and make the suite pass.
3. Add it to `PROVIDERS` in `registry.ts` and its wording to `ACTIVE_PROVIDER_INFO` in `info.ts`.
4. If `partnerAccount`, add its account in the Osta console. If `SIGNATURE`, set the webhook
   secret. Nothing else changes.
5. Pilot on one property before offering it.

## Open questions for the owner

1. ~~Maldives coverage~~: owner confirmed 2026-11-23 that ZimmerStack covers the Maldives OTAs.
   (Support/uptime terms still worth getting in writing before go-live.)
2. ~~Cancel vs flag~~: decided 2026-11-23 (see Phase 0 gap 2 and DECISIONS.md).
3. ~~Partner key vs client keys~~: decided 2026-11-23. Uppsolut's partner key only, Uppsolut
   bills the customer (DECISIONS.md "ZimmerStack runs on the Uppsolut partner account only").
   So Phase 5 builds only the Osta console path for ZimmerStack; no client-side connect form.
   The provider can still declare a hotel-key mode later without engine changes.
4. ~~Licence~~: decided 2026-11-23. ZimmerStack is an add-on enabled per enterprise by Osta
   (see Licensing above and DECISIONS.md).
5. ~~Test customer~~: 2026-11-23, was tied to Beds24 before but is not connected to any channel
   manager now, so the Phase 6 pilot connects them to ZimmerStack directly (no migration).
