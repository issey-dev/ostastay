import { findCountry } from "@/lib/countries";

// MIRA's codes and names for a stored nationality or country. Since 2026-12-22 the app's
// master list IS MIRA's nationality list (src/lib/countries.ts): every entry's alpha3 is a
// MIRA code and its name MIRA's name, and territories MIRA does not list resolve to the
// country MIRA reports them under (Jersey → GBR, Curaçao → NLD…). So this is a lookup, with
// nothing to map. The CSV upload prints the name; the API sends the code.

/** MIRA's code for a stored nationality/country (alpha-2, alpha-3, name or demonym), or
 *  null when it has none (empty, or a nationality the enterprise added itself). */
export function miraCountryCode(value: string | null | undefined): string | null {
  return findCountry(value)?.alpha3 ?? null;
}

/** MIRA's name for a stored nationality/country, or null. */
export function miraCountryName(value: string | null | undefined): string | null {
  return findCountry(value)?.name ?? null;
}
