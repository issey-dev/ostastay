import { isMaldivianNationality } from "@/lib/countries";
import { ageOn } from "@/lib/green-tax-sheet";

// ─── Who pays Green Tax — one rule for posting, quotes, the MIRA sheet and the profile ──
// Owner, 2026-09-25 and 2026-12-21 (DECISIONS "Green Tax per guest", "MIRA guest
// registration"): Green Tax is per person per night. Each guest has a MIRA category:
//   1 subject to Green Tax — the default;
//   2 Maldivian — stored on the profile, picked automatically from a Maldivian nationality;
//   3 not subject to Green Tax, other than Maldivians — stored, set by hand (work permit
//     holders and any other exempt case);
//   4 under the exemption age (EnterpriseSettings.greenTaxExemptAge, default 2) at check-in —
//     NEVER stored: worked out from the date of birth every time, so a child who turns two
//     is charged without anyone changing the profile. It overrides the stored category.
// Categories 2, 3 and 4 pay no Green Tax.
//
// A reservation's head counts (adults / children / infants) stay the basis — not every
// person in a room is a named profile. The named guests who are exempt come OFF those
// counts: see greenTaxPax.

export const GREEN_TAX_CATEGORY = {
  SUBJECT: 1,
  MALDIVIAN: 2,
  NOT_SUBJECT: 3,
  INFANT: 4,
} as const;
export type GreenTaxCategory = (typeof GREEN_TAX_CATEGORY)[keyof typeof GREEN_TAX_CATEGORY];

/** MIRA's names for the categories. */
export const GREEN_TAX_CATEGORY_LABELS: Record<GreenTaxCategory, string> = {
  1: "Persons subject to Green Tax",
  2: "Maldivians",
  3: "Persons not subject to Green Tax (other than Maldivians)",
  4: "Tourists below the age of 2 years",
};

/** Short names for a narrow picker. */
export const GREEN_TAX_CATEGORY_SHORT_LABELS: Record<GreenTaxCategory, string> = {
  1: "Subject to Green Tax",
  2: "Maldivian",
  3: "Not subject (non-Maldivian)",
  4: "Under 2",
};

/** The categories a profile can store (4 is worked out, never picked). */
export const STORED_GREEN_TAX_CATEGORIES = [1, 2, 3] as const;
export type StoredGreenTaxCategory = (typeof STORED_GREEN_TAX_CATEGORIES)[number];

export function isStoredGreenTaxCategory(v: unknown): v is StoredGreenTaxCategory {
  return v === 1 || v === 2 || v === 3;
}

export type GreenTaxExemptReason = "INFANT" | "MALDIVIAN" | "NOT_SUBJECT";

export const EXEMPT_REASON_LABELS: Record<GreenTaxExemptReason, string> = {
  INFANT: "Under the exemption age",
  MALDIVIAN: "Maldivian",
  NOT_SUBJECT: "Not subject to Green Tax",
};

/** What a profile must be loaded with to judge its Green Tax category. */
export const GREEN_TAX_GUEST_SELECT = {
  upid: true,
  dateOfBirth: true,
  nationality: true,
  greenTaxCategory: true,
} as const;

export type GreenTaxGuest = {
  upid?: string;
  dateOfBirth: Date | string | null;
  nationality: string | null;
  greenTaxCategory?: number | null;
};

// Nationality arrives as an alpha-2/alpha-3 code, a country name or a demonym depending on
// the path it came in through (picker, eRegistration, passport MRZ).
export const isMaldivian = isMaldivianNationality;

/**
 * The category to store for a profile when it is saved: a Maldivian nationality always
 * gives 2; otherwise the requested one, where 2 without a Maldivian nationality falls back
 * to 1 (2 is only ever the nationality's), and anything else falls back to 1.
 */
export function storedGreenTaxCategory(requested: unknown, nationality: string | null | undefined): StoredGreenTaxCategory {
  if (isMaldivian(nationality)) return GREEN_TAX_CATEGORY.MALDIVIAN;
  const n = typeof requested === "string" ? Number(requested) : requested;
  if (n === GREEN_TAX_CATEGORY.NOT_SUBJECT) return GREEN_TAX_CATEGORY.NOT_SUBJECT;
  return GREEN_TAX_CATEGORY.SUBJECT;
}

const toDate = (d: Date | string | null | undefined) => (d == null ? null : d instanceof Date ? d : new Date(d));

/** Under the exemption age on `on` (check-in). Unknown birth date → not an infant. */
export function isInfant(dateOfBirth: Date | string | null | undefined, on: Date, exemptAge: number): boolean {
  const dob = toDate(dateOfBirth);
  if (!dob || isNaN(dob.getTime())) return false;
  return ageOn(dob, on) < exemptAge;
}

/** The guest's category on `on` (check-in): 4 when under the exemption age, else the stored
 *  one — with a Maldivian nationality always 2, even if the profile was never re-saved. */
export function greenTaxCategoryOn(guest: GreenTaxGuest, on: Date, exemptAge: number): GreenTaxCategory {
  if (isInfant(guest.dateOfBirth, on, exemptAge)) return GREEN_TAX_CATEGORY.INFANT;
  return storedGreenTaxCategory(guest.greenTaxCategory, guest.nationality);
}

/** Why this guest pays no Green Tax, or null when they pay it. */
export function greenTaxExemptReason(guest: GreenTaxGuest, on: Date, exemptAge: number): GreenTaxExemptReason | null {
  switch (greenTaxCategoryOn(guest, on, exemptAge)) {
    case GREEN_TAX_CATEGORY.INFANT: return "INFANT";
    case GREEN_TAX_CATEGORY.MALDIVIAN: return "MALDIVIAN";
    case GREEN_TAX_CATEGORY.NOT_SUBJECT: return "NOT_SUBJECT";
    default: return null;
  }
}

// A named exempt guest comes off the children count when they are a minor by birth date,
// otherwise off the adults count (either falls back to the other when its count is used
// up). The booking's child/adult split carries no ages, so this is the best reading.
const MINOR_AGE = 18;

export type GreenTaxPax = {
  /** Adults and children who pay Green Tax. Infants never do. */
  adults: number;
  children: number;
  /** The named guests who were taken off, and why — for the folio note and the UI. */
  exempt: { upid?: string; reason: GreenTaxExemptReason }[];
};

/**
 * The per-person Green Tax basis for one reservation: its head counts less the named
 * guests (primary + accompanying, each once) who are exempt.
 *
 * - An exempt INFANT belongs in the `infants` bucket, which is already untaxed. Only when
 *   more guests are named as infants than the booking counts as infants were the extra
 *   ones counted as children/adults — those come off (children first).
 * - Any other exempt guest (Maldivian, not subject) comes off children when a
 *   minor, else adults.
 * Never below zero: the head counts cap it.
 */
export function greenTaxPax(
  res: { adults: number; children: number; infants?: number | null; checkInDate: Date },
  guests: GreenTaxGuest[],
  exemptAge: number
): GreenTaxPax {
  let adults = Math.max(0, res.adults);
  let children = Math.max(0, res.children);
  const exempt: GreenTaxPax["exempt"] = [];

  const takeOff = (childFirst: boolean) => {
    if (childFirst && children > 0) children -= 1;
    else if (adults > 0) adults -= 1;
    else if (children > 0) children -= 1;
  };

  // Each person once — a profile can be both the primary and listed as accompanying.
  const seen = new Set<string>();
  const unique = guests.filter((g) => {
    if (!g.upid) return true;
    if (seen.has(g.upid)) return false;
    seen.add(g.upid);
    return true;
  });

  let namedInfants = 0;
  for (const g of unique) {
    const reason = greenTaxExemptReason(g, res.checkInDate, exemptAge);
    if (!reason) continue;
    exempt.push({ upid: g.upid, reason });
    if (reason === "INFANT") {
      namedInfants += 1;
      continue;
    }
    const dob = toDate(g.dateOfBirth);
    const minor = !!dob && !isNaN(dob.getTime()) && ageOn(dob, res.checkInDate) < MINOR_AGE;
    takeOff(minor);
  }
  // Named infants the booking did not count as infants were counted as children/adults.
  for (let i = Math.max(0, res.infants ?? 0); i < namedInfants; i++) takeOff(true);

  return { adults, children, exempt };
}

/** The named guests on a reservation, primary first — the input greenTaxPax expects. */
export function reservationGuests<G extends GreenTaxGuest>(res: {
  primaryGuest: G | null;
  accompanyingGuests: { profile: G | null }[];
}): G[] {
  const out: G[] = [];
  if (res.primaryGuest) out.push(res.primaryGuest);
  for (const a of res.accompanyingGuests) if (a.profile) out.push(a.profile);
  return out;
}
