// Fixed guest lists — the same for every enterprise, with nothing to configure (owner,
// 2026-12-21, DECISIONS "MIRA guest registration"). MIRA accepts only these values, so they
// are not SystemCode lists any more and the Hub's Guest Lists no longer offers them.
// No server imports: pickers, forms and API routes all use this file.

export const TITLES = [
  { code: "MR", label: "Mr" },
  { code: "MRS", label: "Mrs" },
  { code: "MS", label: "Ms" },
] as const;
export type TitleCode = (typeof TITLES)[number]["code"];

export const GENDERS = [
  { code: "M", label: "Male" },
  { code: "F", label: "Female" },
] as const;
export type GenderCode = (typeof GENDERS)[number]["code"];

// Identification types (owner, 2026-12-21): fixed, not configurable.
export const ID_TYPES = [
  { code: "PASSPORT", label: "Passport" },
  { code: "NATIONAL_ID", label: "National ID" },
  { code: "VISA", label: "Visa" },
  { code: "DRIVERS_LICENSE", label: "Driver's license" },
  { code: "OTHER", label: "Other" },
] as const;
export type IdTypeCode = (typeof ID_TYPES)[number]["code"];

const key = (v: string | null | undefined) => (v ?? "").trim().toUpperCase().replace(/[.\s'’-]/g, "");

// Each normalizer accepts the code, the label or a common spelling (eRegistration and
// passport scans send MALE / FEMALE; older data may hold "Mr." or "NID") and returns the
// stored code, or null when the value is not one MIRA accepts.

export function normalizeTitle(v: string | null | undefined): TitleCode | null {
  const k = key(v);
  if (k === "MR" || k === "MISTER") return "MR";
  if (k === "MRS" || k === "MISSUS") return "MRS";
  if (k === "MS" || k === "MISS") return "MS";
  return null;
}

export function normalizeGender(v: string | null | undefined): GenderCode | null {
  const k = key(v);
  if (k === "M" || k === "MALE") return "M";
  if (k === "F" || k === "FEMALE") return "F";
  return null;
}

export function normalizeIdType(v: string | null | undefined): IdTypeCode | null {
  const k = key(v).replace(/_/g, "");
  if (!k) return null;
  if (k === "PASSPORT" || k === "PP") return "PASSPORT";
  if (k === "NATIONALID" || k === "NID" || k === "NATIONALIDCARD" || k === "NATIONALIDENTITYCARD" || k === "IDCARD") return "NATIONAL_ID";
  if (k === "VISA") return "VISA";
  if (k === "DRIVERSLICENSE" || k === "DRIVERSLICENCE" || k === "DRIVINGLICENSE" || k === "DRIVINGLICENCE" || k === "DL") return "DRIVERS_LICENSE";
  return "OTHER";
}

/** The gender a title implies: Mr → Male; Mrs, Ms → Female. */
export function genderForTitle(title: string | null | undefined): GenderCode | null {
  const t = normalizeTitle(title);
  return t === "MR" ? "M" : t === "MRS" || t === "MS" ? "F" : null;
}

const labelOf = (list: readonly { code: string; label: string }[], v: string | null | undefined) =>
  v ? list.find((o) => o.code === v)?.label ?? null : null;

export const titleLabel = (v: string | null | undefined) => labelOf(TITLES, normalizeTitle(v));
export const genderLabel = (v: string | null | undefined) => labelOf(GENDERS, normalizeGender(v));
export const idTypeLabel = (v: string | null | undefined) => labelOf(ID_TYPES, normalizeIdType(v));

/** The categories that used to be SystemCode lists and are now fixed. */
export const FIXED_GUEST_LIST_CATEGORIES = ["TITLE", "GENDER", "ID_TYPE"] as const;
