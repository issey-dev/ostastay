import { randomUUID } from "crypto";
import { ChannelApiError, ChannelAuthError } from "@/lib/channels/core/errors";
import type { ChannelCallLog, ChannelLogSink, RateLimitInfo } from "@/lib/channels/core/types";
import { redactErrorMessage, redactForLog, redactHeaders } from "@/lib/channels/redact";

// ZimmerStack Connect API v1 (https://docs.zimmerstack.com/llms-full.txt, read 2026-12-22).
//
//   Auth      Authorization: Bearer zsk_live_… | zsk_test_…  Never expires from disuse.
//   Hotel     X-ZS-Property names the hotel. Required with a company key, harmless with a hotel key.
//   Answers   { statuscode, message, data }. A refusal carries a stable data.code.
//   Writes    x-idempotency-key, so a retried request can never land twice.
const BASE = process.env.ZIMMERSTACK_API_BASE_URL ?? "https://api.zimmerstack.com/api/v1/connect-api/v1";

const TIMEOUT_MS = 30_000;
/** Their budgets are per minute, so a longer wait than this is not a busy minute: give up and let
 *  the next scheduled push do it. */
const MAX_WAIT_SEC = 65;
const MAX_ATTEMPTS = 3;

/** Their code, in words an operator can act on. Anything else shows ZimmerStack's own message. */
const PLAIN: Record<string, string> = {
  API_KEY_INVALID: "ZimmerStack does not recognise this API key",
  API_KEY_REVOKED: "This ZimmerStack API key was revoked",
  API_KEY_EXPIRED: "This ZimmerStack API key has expired",
  IP_NOT_ALLOWED: "This ZimmerStack API key may not be used from our server's address",
  PROPERTY_REQUIRED: "No ZimmerStack property id is set for this property",
  PROPERTY_NOT_FOUND: "ZimmerStack has no hotel with this property id that our key can reach",
  PROPERTY_UNAVAILABLE: "This hotel is no longer available in ZimmerStack",
  CHANNEL_MANAGER_DISABLED: "This hotel is not set up for channels in ZimmerStack yet",
  ARI_NOT_AUTHORITATIVE: "This hotel is not live in ZimmerStack yet, so nothing was sent",
  WRITES_FROZEN: "ZimmerStack has paused all updates for now",
  WRITES_SUSPENDED: "ZimmerStack has suspended our updates. Contact their support",
  NOT_READY: "ZimmerStack's checks for going live have not all passed yet",
  RATE_LIMITED: "ZimmerStack is limiting how fast we can send",
};

export class ZimmerStackError extends ChannelApiError {
  constructor(message: string, httpStatus: number, public code: string | null) {
    super(message, httpStatus);
  }
}

type Json = Record<string, unknown>;
export const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/** The key's own budget, from `RateLimit: "key";r=117;t=42, …` and `RateLimit-Policy: "key";q=120;w=60, …`. */
function readRateLimit(headers: Headers | undefined): RateLimitInfo | null {
  const left = /"key";r=(\d+);t=(\d+)/.exec(headers?.get?.("RateLimit") ?? "");
  const quota = /"key";q=(\d+)/.exec(headers?.get?.("RateLimit-Policy") ?? "");
  return left && quota ? { total: Number(quota[1]), remaining: Number(left[1]), resetsInSec: Number(left[2]) } : null;
}

export type Call = {
  apiKey: string;
  propertyId?: string | null;
  sink?: ChannelLogSink;
  /** Say we know the hotel is not live yet, so prices are stored for its go-live, not refused. */
  beforeGoLive?: boolean;
};

/** One request, repeated only where ZimmerStack says it is safe: a 429, a 5xx or no answer. */
export async function call(
  c: Call,
  method: "GET" | "PUT" | "POST",
  path: string,
  operation: string,
  body?: { updates: unknown[] }
): Promise<Json> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${c.apiKey}`,
    ...(c.propertyId ? { "X-ZS-Property": c.propertyId } : {}),
    ...(c.beforeGoLive ? { "X-ZS-Before-Go-Live": "true" } : {}),
    ...(body ? { "Content-Type": "application/json" } : {}),
    ...(method === "GET" ? {} : { "x-idempotency-key": randomUUID() }),
  };

  for (let attempt = 1; ; attempt++) {
    const startedAt = Date.now();
    const log = async (entry: Pick<ChannelCallLog, "ok" | "httpStatus" | "responseSummary" | "errorMessage"> & { rateLimit?: RateLimitInfo | null }) => {
      try {
        await c.sink?.({
          direction: operation === "booking.poll" ? "INBOUND" : "OUTBOUND",
          operation,
          endpoint: path.split("?")[0],
          latencyMs: Date.now() - startedAt,
          requestSummary: `${redactHeaders(headers)}${body ? ` ${redactForLog({ count: body.updates.length })}` : ""}`,
          ...entry,
        });
      } catch (e) {
        console.error("channel log sink failed", e);
      }
    };

    let error: ZimmerStackError;
    let waitSec = 1;
    try {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const json = (await res.json().catch(() => null)) as unknown;
      const data = obj(obj(json).data);
      const answered = res.ok && json !== null;
      const code = typeof data.code === "string" ? data.code : null;
      const said = obj(json).message;
      const message = answered
        ? null
        : redactErrorMessage((code && PLAIN[code]) || (typeof said === "string" && said) || `ZimmerStack request failed (HTTP ${res.status})`);
      await log({
        ok: answered,
        httpStatus: res.status,
        responseSummary: redactForLog({ code, status: data.status ?? null }),
        errorMessage: message,
        rateLimit: readRateLimit(res.headers),
      });
      if (message === null) return data;
      if (res.status === 401 || res.status === 403) throw new ChannelAuthError(message);

      error = new ZimmerStackError(message, res.status, code);
      if (res.status !== 429 && res.status < 500) throw error;
      const retryAfter = res.headers?.get?.("Retry-After");
      if (retryAfter && Number.isFinite(Number(retryAfter))) waitSec = Number(retryAfter);
    } catch (e) {
      if (e instanceof ChannelAuthError || e instanceof ZimmerStackError) throw e;
      const message = redactErrorMessage(`Could not reach ZimmerStack: ${e instanceof Error ? e.message : "network error"}`);
      await log({ ok: false, httpStatus: null, responseSummary: "", errorMessage: message });
      error = new ZimmerStackError(message, 0, null);
    }
    if (attempt >= MAX_ATTEMPTS || waitSec > MAX_WAIT_SEC) throw error;
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
}

export function toConnectionError(e: unknown): string {
  if (e instanceof ChannelAuthError) return `Authentication failed: ${e.message}`;
  if (e instanceof ZimmerStackError) return e.code || e.httpStatus === 0 ? e.message : `${e.message} (HTTP ${e.httpStatus})`;
  return e instanceof Error ? redactErrorMessage(e.message) : "Unknown error";
}
