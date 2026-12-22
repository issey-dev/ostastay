import type { ProviderContext, PushCheck, PushOutcome } from "@/lib/channels/provider";
import type { ChannelAvailabilityPlan, ChannelNight } from "@/lib/channels/sync";
import { call, obj, ZimmerStackError } from "./client";

// Room counts, stay rules and prices are three separate writes. Each is accepted with a batch id
// and applied later ("sent is not held"), so a push has landed only when every batch has.

type Range = { dateFrom: string; dateTo: string };
export type AvailabilityUpdate = Range & { roomTypeId: number | string; available: number };
export type RateUpdate = Range & { ratePlanId: number | string; rate: string; currency: string };
export type RestrictionUpdate = Range & { ratePlanId: number | string; stopSell: boolean };
export type ZimmerStackPayload = {
  availability: AvailabilityUpdate[];
  restrictions: RestrictionUpdate[];
  rates: RateUpdate[];
};

// Their limits for one request.
const MAX_UPDATES = 1000;
const MAX_CELLS = 5000;

/** Runs of consecutive nights with the same value. A null value is left out and ends its run. */
function ranges<T extends string | number | boolean>(nights: ChannelNight[], value: (n: ChannelNight) => T | null) {
  const out: (Range & { value: T })[] = [];
  let open = false;
  for (const n of nights) {
    const v = value(n);
    const last = out[out.length - 1];
    if (v === null) open = false;
    else if (open && last.value === v) last.dateTo = n.date;
    else {
      out.push({ dateFrom: n.date, dateTo: n.date, value: v });
      open = true;
    }
  }
  return out;
}

// Their ids are numbers. Anything else is passed as typed: they refuse that one entry and the
// refusal is reported, where a guess could address the wrong room.
const wireId = (id: string) => (/^\d+$/.test(id) ? Number(id) : id);

export function buildPayload(plan: ChannelAvailabilityPlan): ZimmerStackPayload {
  const payload: ZimmerStackPayload = { availability: [], restrictions: [], rates: [] };
  for (const rt of plan.roomTypes) {
    for (const { value, ...r } of ranges(rt.nights, (n) => n.available)) {
      payload.availability.push({ roomTypeId: wireId(rt.externalRoomId), ...r, available: value });
    }
    for (const rateId of rt.rateIds) {
      const ratePlanId = wireId(rateId);
      // A night without a price is closed: ZimmerStack would sell it at the plan's standing price,
      // which nobody set in the PMS. Open nights say so too: that is what reopens them.
      for (const { value, ...r } of ranges(rt.nights, (n) => n.closed || n.prices[rateId] == null)) {
        payload.restrictions.push({ ratePlanId, ...r, stopSell: value });
      }
      for (const { value, ...r } of ranges(rt.nights, (n) => n.prices[rateId]?.toFixed(2) ?? null)) {
        payload.rates.push({ ratePlanId, ...r, rate: value, currency: plan.currency });
      }
    }
  }
  return payload;
}

const nightsIn = (r: Range) => Math.round((Date.parse(r.dateTo) - Date.parse(r.dateFrom)) / 86_400_000) + 1;

function chunks<T extends Range>(updates: T[]): T[][] {
  const out: T[][] = [];
  let cells = 0;
  for (const u of updates) {
    const n = nightsIn(u);
    if (out.length === 0 || out[out.length - 1].length >= MAX_UPDATES || cells + n > MAX_CELLS) {
      out.push([]);
      cells = 0;
    }
    out[out.length - 1].push(u);
    cells += n;
  }
  return out;
}

/** Refusals of a value we sent, as opposed to of the key, the hotel or the moment. */
const VALUE_REFUSED = new Set([
  "VALIDATION", "RANGE_INVALID", "UNKNOWN_ROOM_TYPE", "UNKNOWN_RATE_PLAN", "CURRENCY_MISMATCH", "RATE_OUT_OF_BAND", "NOTHING_ACCEPTED",
]);

type Sent = { batches: string[]; refused: string[] };
type Collected = Sent & { refusedIds: Set<unknown> };

/** One bad value fails its whole request, so a refused request is halved, by room type or rate
 *  plan, until the bad one stands alone: a wrong price must not keep a sold room on sale. */
type PushContext = ProviderContext & { beforeGoLive?: boolean };

async function send(ctx: PushContext, path: string, updates: Range[], idOf: (u: never) => unknown, sent: Collected): Promise<void> {
  try {
    const data = await call({ apiKey: ctx.auth, propertyId: ctx.externalPropertyId, sink: ctx.sink, beforeGoLive: ctx.beforeGoLive }, "PUT", path, `ari.push${path.replace("/", ".")}`, { updates });
    if (typeof data.batchId === "string") sent.batches.push(data.batchId);
    for (const r of Array.isArray(data.rejected) ? data.rejected : []) sent.refused.push(String(obj(r).error ?? "a value was refused"));
  } catch (e) {
    if (!(e instanceof ZimmerStackError) || !e.code || !VALUE_REFUSED.has(e.code)) throw e;
    const ids = [...new Set(updates.map((u) => idOf(u as never)))];
    if (ids.length === 1) {
      sent.refused.push(e.message);
      sent.refusedIds.add(ids[0]);
      return;
    }
    const half = new Set(ids.slice(0, Math.ceil(ids.length / 2)));
    await send(ctx, path, updates.filter((u) => half.has(idOf(u as never))), idOf, sent);
    await send(ctx, path, updates.filter((u) => !half.has(idOf(u as never))), idOf, sent);
  }
}

const summary = (refused: string[]) => [...new Set(refused)].slice(0, 5).join("; ");

/** Closings, then prices, then openings. */
async function sendPrices(p: ZimmerStackPayload, ctx: PushContext, sent: Collected): Promise<void> {
  const planOf = (u: RateUpdate | RestrictionUpdate) => u.ratePlanId;
  // Closings go on their own: ZimmerStack takes a request that only closes even while it has
  // paused the hotel's other updates.
  for (const c of chunks(p.restrictions.filter((u) => u.stopSell))) await send(ctx, "/restrictions", c, planOf, sent);
  // Openings go after the prices, and not at all for a plan whose price was refused, so a night
  // is not opened before it has its price.
  const refusedPrices: Collected = { ...sent, refusedIds: new Set() };
  for (const c of chunks(p.rates)) await send(ctx, "/rates", c, planOf, refusedPrices);
  const openings = p.restrictions.filter((u) => !u.stopSell && !refusedPrices.refusedIds.has(u.ratePlanId));
  for (const c of chunks(openings)) await send(ctx, "/restrictions", c, planOf, sent);
}

/** For a hotel not live yet: ZimmerStack keeps these until it is. Room counts cannot be sent ahead. */
export async function sendAhead(payload: unknown, ctx: ProviderContext): Promise<{ refused: string | null }> {
  const sent: Collected = { batches: [], refused: [], refusedIds: new Set() };
  await sendPrices(payload as ZimmerStackPayload, { ...ctx, beforeGoLive: true }, sent);
  return { refused: sent.refused.length > 0 ? summary(sent.refused) : null };
}

export async function push(payload: unknown, ctx: ProviderContext): Promise<PushOutcome> {
  const p = payload as ZimmerStackPayload;
  const sent: Collected = { batches: [], refused: [], refusedIds: new Set() };
  // Room counts first: they are what prevents a double booking.
  for (const c of chunks(p.availability)) await send(ctx, "/availability", c, (u: AvailabilityUpdate) => u.roomTypeId, sent);
  await sendPrices(p, ctx, sent);

  if (sent.batches.length > 0) return { state: "PENDING", ref: JSON.stringify({ batches: sent.batches, refused: [...new Set(sent.refused)].slice(0, 5) }) };
  if (sent.refused.length > 0) throw new ZimmerStackError(`ZimmerStack refused everything: ${summary(sent.refused)}`, 422, "NOTHING_ACCEPTED");
  return { state: "CONFIRMED" };
}

export async function checkPush(ref: string, ctx: ProviderContext): Promise<PushCheck> {
  const { batches, refused } = JSON.parse(ref) as Sent;
  const problems = [...refused];
  for (const id of batches) {
    const b = await call({ apiKey: ctx.auth, propertyId: ctx.externalPropertyId, sink: ctx.sink }, "GET", `/batches/${encodeURIComponent(id)}`, "ari.check");
    if (b.status === "failed") {
      const unreachable = (Array.isArray(b.unreachable) ? b.unreachable : []).map((u) => String(obj(u).message ?? ""));
      problems.push(...(b.lastError ? [String(b.lastError)] : []), ...unreachable.filter(Boolean));
      if (!b.lastError && unreachable.length === 0) problems.push("ZimmerStack could not deliver an update");
    } else if (b.status !== "landed") {
      return { state: "PENDING" };
    }
  }
  return problems.length > 0 ? { state: "PARTIAL", refused: summary(problems) } : { state: "LANDED" };
}
