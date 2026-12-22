import type { MiraGuestRecord } from "@/lib/mira/guest-record";

// MIRA's MGIS Taxpayer Integration API (UAT spec: https://api-uat.mgis.gov.mv/swagger/v1/swagger.json,
// read 2026-12-22). We push to MIRA with the API key MIRA issues to the establishment
// (owner, 2026-12-22): every request carries "Authorization: ApiKey <key>".
//
// Used here, as tested on UAT with a real key (2026-12-22):
//   - POST /api/v1/integration/register, one guest: creates (201) or updates (200), matched on
//     miraId or externalId; answers the stored GuestResponse (miraId included). Not the bulk
//     endpoint: on UAT bulk did not keep the date of birth and ignored cancelRegistration.
//   - PUT /api/v1/integration/update with cancelRegistration: true cancels; a cancelled record
//     then answers 404, and its Reg No is free again.
//   - the reference lists, which double as the connection test.
// MIRA refuses a check-in in the future, and a Reg No another active guest of the
// establishment holds (in the same year; numbers restart each year).

export const MGIS_UAT_URL = "https://api-uat.mgis.gov.mv";
const TIMEOUT_MS = 30_000;
/** Guests sent in one run; the next run sends the rest. */
export const MGIS_BATCH_SIZE = 50;

/** MIRA's GuestRequest, field for field. */
export type MgisGuestRequest = {
  isVIP: boolean;
  guestName: string;
  title: "mr" | "mrs" | "ms" | null;
  identificationNumber: string | null;
  nationality: string | null;
  countryOfResidence: string | null;
  gender: "Male" | "Female" | null;
  dateOfBirth: string | null;
  checkInDate: string;
  checkInTime: string;
  checkOutDate: string | null;
  checkOutTime: string | null;
  arrivalFlightNo: string | null;
  departureFlightNo: string | null;
  roomNo: string | null;
  visaCategoryId: number;
  bookingMethodsId: number;
  bookingMethod: string | null;
  bookingReferenceNo: string;
  guestRegistrationNo: number | null;
  miraId: string | null;
  externalId: string;
  cancelRegistration: boolean;
};

export type MgisRegisterResult = {
  sequenceNumber?: number;
  miraId?: string | null;
  externalId?: string | null;
  status?: string | null;
  isSuccess?: boolean;
  errorCode?: string | null;
  errors?: { fieldName?: string | null; errorMessage?: string | null }[] | null;
};

export type MgisBulkResponse = {
  status?: string | null;
  submittedCount?: number;
  successfulCount?: number;
  failedCount?: number;
  results?: MgisRegisterResult[] | null;
};

/** What MIRA stores and answers for a guest (its "GuestResponce"); only what we read. */
export type MgisGuestResponse = { miraId?: string | null; externalId?: string | null; cancelled?: boolean };

export type MgisReferenceItem = { id: number; code: string | null; name: string | null };

export class MgisError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A calendar date (UTC midnight) as MGIS writes it: "2026-10-25T00:00:00", no zone. */
export function mgisDate(d: Date | null | undefined): string | null {
  if (!d) return null;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T00:00:00`;
}

/** A date with the property's local "HH:mm": "2026-10-25T14:30:00". */
export function mgisDateTime(d: Date, hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  const time = m ? `${pad(Number(m[1]))}:${m[2]}:00` : "00:00:00";
  return `${mgisDate(d)!.slice(0, 10)}T${time}`;
}

const lower = (title: string | null) => {
  const t = title?.toLowerCase();
  return t === "mr" || t === "mrs" || t === "ms" ? t : null;
};

/**
 * The GuestRequest for one record. Check-out stays empty until the guest has actually left
 * (MGIS keeps the stay open). The Green Tax category is MIRA's visa category id.
 */
export function toGuestRequest(r: MiraGuestRecord, ids: { externalId: string; miraId: string | null }): MgisGuestRequest {
  return {
    isVIP: r.isVip,
    guestName: r.guestName,
    title: lower(r.title),
    identificationNumber: r.identificationNumber,
    nationality: r.nationalityCode,
    countryOfResidence: r.residenceCode,
    gender: r.gender === "Male" || r.gender === "Female" ? r.gender : null,
    dateOfBirth: mgisDate(r.dateOfBirth),
    checkInDate: mgisDate(r.checkInDate)!,
    checkInTime: mgisDateTime(r.checkInDate, r.checkInTime),
    checkOutDate: r.checkedOut ? mgisDate(r.checkOutDate) : null,
    checkOutTime: r.checkedOut ? mgisDateTime(r.checkOutDate, r.checkOutTime) : null,
    arrivalFlightNo: r.arrivalFlightNo,
    departureFlightNo: r.departureFlightNo,
    roomNo: r.roomNo,
    visaCategoryId: r.category,
    bookingMethodsId: r.bookingMethodId ?? 0,
    bookingMethod: r.bookingMethod,
    bookingReferenceNo: r.bookingReferenceNo,
    guestRegistrationNo: r.registrationNo,
    miraId: ids.miraId,
    externalId: ids.externalId,
    cancelRegistration: false,
  };
}

export type MgisConnection = { baseUrl: string; apiKey: string };

/** Only https, and only a bare origin: the key must never be sent anywhere else by a typo. */
export function normaliseBaseUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** A short, safe description of a failed response (never echoes the key). */
function describe(status: number, body: unknown): string {
  if (status === 401 || status === 403) return `MIRA refused the API key (${status}).`;
  if (typeof body === "string" && body.trim()) return `MIRA answered ${status}: ${body.trim().slice(0, 300)}`;
  if (body && typeof body === "object") {
    const b = body as { message?: unknown; title?: unknown; errorMessage?: unknown; errors?: unknown };
    // A refused guest (seen on UAT): errorMessage: [{ fieldName, errorMessage }].
    const list = Array.isArray(b.errorMessage) ? b.errorMessage : Array.isArray(b.errors) ? b.errors : null;
    const fields = (list ?? [])
      .map((e: { fieldName?: unknown; errorMessage?: unknown }) =>
        typeof e?.errorMessage === "string" ? (typeof e.fieldName === "string" && e.fieldName ? `${e.fieldName}: ${e.errorMessage}` : e.errorMessage) : null,
      )
      .filter(Boolean)
      .join("; ");
    if (fields) return `MIRA answered ${status}: ${fields.slice(0, 300)}`;
    const msg = typeof b.message === "string" ? b.message : typeof b.errorMessage === "string" ? b.errorMessage : typeof b.title === "string" ? b.title : null;
    if (msg) return `MIRA answered ${status}: ${msg.slice(0, 300)}`;
  }
  return `MIRA answered ${status}.`;
}

export async function mgisFetch<T>(
  conn: MgisConnection,
  path: string,
  init: { method: "GET" | "POST" | "PUT"; body?: unknown } = { method: "GET" },
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const base = normaliseBaseUrl(conn.baseUrl);
  if (!base) throw new MgisError("The MIRA address must be an https address.", null);
  let res: Response;
  try {
    res = await fetchImpl(base + path, {
      method: init.method,
      headers: {
        Authorization: `ApiKey ${conn.apiKey}`,
        Accept: "application/json",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new MgisError(timedOut ? "MIRA did not answer in time." : "Could not reach MIRA.", null);
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  if (!res.ok) throw new MgisError(describe(res.status, body), res.status);
  return body as T;
}

/** Create or update one guest. Throws MgisError: 4xx is this guest refused, else MIRA unreachable. */
export function registerGuest(conn: MgisConnection, guest: MgisGuestRequest, fetchImpl?: typeof fetch) {
  return mgisFetch<MgisGuestResponse>(conn, "/api/v1/integration/register", { method: "POST", body: { ...guest, cancelRegistration: false } }, fetchImpl);
}

/** Cancel one guest's record. A record MIRA no longer has (404) counts as cancelled. */
export async function cancelGuest(conn: MgisConnection, guest: MgisGuestRequest, fetchImpl?: typeof fetch): Promise<void> {
  try {
    await mgisFetch<MgisGuestResponse>(conn, "/api/v1/integration/update", { method: "PUT", body: { ...guest, cancelRegistration: true } }, fetchImpl);
  } catch (e) {
    if (e instanceof MgisError && e.status === 404) return;
    throw e;
  }
}

/** Whether a failure is about this guest (MIRA refused it) rather than MIRA being unreachable. */
export function isGuestRefusal(e: unknown): boolean {
  return e instanceof MgisError && e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403 && e.status !== 429;
}

/** Many guests at once. Not used for sending (see the top of this file); kept for reference. */
export function registerBulk(conn: MgisConnection, guests: MgisGuestRequest[], requestId: string, fetchImpl?: typeof fetch) {
  return mgisFetch<MgisBulkResponse>(
    conn,
    "/api/v1/integration/register/bulk",
    { method: "POST", body: { requestId, submittedAt: new Date().toISOString(), guests } },
    fetchImpl,
  );
}

/** MIRA's lists: also the connection test (any authenticated call). */
export async function referenceLists(conn: MgisConnection, fetchImpl?: typeof fetch) {
  const [bookingMethods, visaCategories] = await Promise.all([
    mgisFetch<MgisReferenceItem[]>(conn, "/api/v1/integration/booking-methods", { method: "GET" }, fetchImpl),
    mgisFetch<MgisReferenceItem[]>(conn, "/api/v1/integration/visa-categories", { method: "GET" }, fetchImpl),
  ]);
  return { bookingMethods: bookingMethods ?? [], visaCategories: visaCategories ?? [] };
}

/** One line of what MIRA objected to for a guest. */
export function resultError(r: MgisRegisterResult): string {
  const parts = (r.errors ?? [])
    .map((e) => [e.fieldName, e.errorMessage].filter(Boolean).join(": "))
    .filter(Boolean);
  return (parts.length ? parts.join("; ") : r.errorCode || r.status || "Refused by MIRA").slice(0, 500);
}
