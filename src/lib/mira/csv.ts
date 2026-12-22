import type { MiraGuestRecord } from "@/lib/mira/guest-record";

// MIRA's guest upload CSV ("GuestUploadTemplate", supplied 2026-12-21): these 18 headers in
// this order, one row per guest registration, dates DD/MM/YY, times H:mm:ss, country names
// as MIRA spells them, VIP as Yes/No. Plain UTF-8 (no BOM) with CRLF, as the template is.
export const MIRA_CSV_HEADERS = [
  "Guest Registration No.",
  "Title",
  "Name of Guest",
  "Gender",
  "Category",
  "Date of birth",
  "Identification No.",
  "Nationality",
  "Country of Residence",
  "Booking Method",
  "Check-in Date",
  "Check-in Time",
  "Check-out Date",
  "Check-out Time",
  "Room No.",
  "Booking Reference No.",
  "External Id",
  "VIP Guest",
] as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** DD/MM/YY of a calendar date stored as UTC midnight. */
export function miraDate(d: Date | string | null | undefined): string {
  if (!d) return "";
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return "";
  return `${pad(x.getUTCDate())}/${pad(x.getUTCMonth() + 1)}/${pad(x.getUTCFullYear() % 100)}`;
}

/** "07:26" → "7:26:00". */
export function miraTime(hhmm: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? "");
  return m ? `${Number(m[1])}:${m[2]}:00` : "";
}

export function miraCsvRow(r: MiraGuestRecord): string[] {
  return [
    String(r.registrationNo),
    r.title ?? "",
    r.guestName,
    r.gender ?? "",
    String(r.category),
    miraDate(r.dateOfBirth),
    r.identificationNumber ?? "",
    (r.nationalityName ?? "").toUpperCase(),
    (r.residenceName ?? "").toUpperCase(),
    r.bookingMethod ?? "",
    miraDate(r.checkInDate),
    miraTime(r.checkInTime),
    miraDate(r.checkOutDate),
    miraTime(r.checkOutTime),
    r.roomNo ?? "",
    r.bookingReferenceNo,
    r.externalId,
    r.isVip ? "Yes" : "No",
  ];
}

const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function miraCsv(records: MiraGuestRecord[]): Buffer {
  const lines = [MIRA_CSV_HEADERS as readonly string[], ...records.map(miraCsvRow)].map((r) => r.map(cell).join(","));
  return Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
}
