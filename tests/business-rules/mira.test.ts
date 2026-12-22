import { describe, it, expect } from "vitest";
import { genderForTitle, normalizeGender, normalizeIdType, normalizeTitle } from "@/lib/guest-lists";
import { miraCountryCode, miraCountryName } from "@/lib/mira/countries";
import { COUNTRIES, ISO_COUNTRIES, findCountry } from "@/lib/countries";
import { DIAL_OPTIONS } from "@/lib/dial-codes";
import { buildNationalities } from "@/lib/nationalities";
import { MIRA_CSV_HEADERS, miraCsv, miraDate, miraTime } from "@/lib/mira/csv";
import { BOOKING_METHOD_IDS } from "@/lib/green-tax-sheet";
import type { MiraGuestRecord } from "@/lib/mira/guest-record";

// Owner, 2026-12-21 (DECISIONS "MIRA guest registration").

describe("fixed guest lists", () => {
  it("title is Mr, Mrs or Ms only; gender Male or Female only", () => {
    expect(["Mr", "mr.", "MR", "Mister"].map(normalizeTitle)).toEqual(["MR", "MR", "MR", "MR"]);
    expect(normalizeTitle("Mrs.")).toBe("MRS");
    expect(normalizeTitle("Miss")).toBe("MS");
    expect(normalizeTitle("Dr")).toBeNull();
    expect(["M", "male", "MALE"].map(normalizeGender)).toEqual(["M", "M", "M"]);
    expect(normalizeGender("FEMALE")).toBe("F");
    expect(normalizeGender("OTHER")).toBeNull();
  });

  it("gender follows the title", () => {
    expect(genderForTitle("MR")).toBe("M");
    expect(genderForTitle("MRS")).toBe("F");
    expect(genderForTitle("MS")).toBe("F");
    expect(genderForTitle(null)).toBeNull();
  });

  it("ID types are the five fixed ones; anything else is Other", () => {
    expect(normalizeIdType("NID")).toBe("NATIONAL_ID");
    expect(normalizeIdType("Driver's license")).toBe("DRIVERS_LICENSE");
    expect(normalizeIdType("visa")).toBe("VISA");
    expect(normalizeIdType("Seaman book")).toBe("OTHER");
    expect(normalizeIdType("")).toBeNull();
  });
});

describe("The nationality and country list is MIRA's", () => {
  it("has one entry per MIRA code, every code unique, with MIRA's names", () => {
    expect(COUNTRIES).toHaveLength(247);
    expect(new Set(COUNTRIES.map((c) => c.alpha3)).size).toBe(247);
    expect(new Set(COUNTRIES.map((c) => c.alpha2)).size).toBe(247);
    expect(findCountry("CI")).toMatchObject({ alpha3: "CIV", name: "Cote d'Ivoire", nationality: "Ivorian" });
    expect(findCountry("AE")).toMatchObject({ name: "United Arab Emirates", nationality: "Emiratis" });
    expect(findCountry("XK")).toMatchObject({ alpha3: "XKK", name: "Kosovo" });
    expect(findCountry("ZR")).toMatchObject({ alpha3: "ZRE", name: "Zaire" });
    expect(findCountry("DM")?.nationality).toBe("Dominican"); // MIRA's "Norwegian" is a slip
  });

  it("finds an entry by any of MIRA's names for it", () => {
    expect(findCountry("Ivory Coast")?.alpha2).toBe("CI");
    expect(findCountry("Russian Federation")?.alpha2).toBe("RU");
    expect(findCountry("Kittitian")?.alpha2).toBe("KN");
    expect(findCountry("Norwegian")?.alpha2).toBe("NO");
    expect(findCountry("Dominican")?.alpha2).toBe("DO");
    expect(buildNationalities().find((o) => o.code === "CI")?.aliases).toContain("Ivory Coast");
  });

  it("does not offer territories MIRA lacks, but still resolves them to the parent", () => {
    for (const code of ["AX", "JE", "IM", "MF", "CW", "SX", "BQ"]) expect(COUNTRIES.some((c) => c.alpha2 === code)).toBe(false);
    expect(findCountry("JE")?.alpha2).toBe("GB");
    expect(findCountry("CUW")?.alpha2).toBe("NL");
    expect(findCountry("RKS")?.alpha2).toBe("XK"); // Kosovo in a passport MRZ
    expect(findCountry("Curaçao")?.alpha2).toBe("NL");
  });

  it("keeps the full ISO list for phone numbers", () => {
    expect(ISO_COUNTRIES.some((c) => c.alpha2 === "JE")).toBe(true);
    expect(DIAL_OPTIONS.find((d) => d.alpha2 === "JE")?.dial).toBe("44");
  });
});

describe("MIRA country codes", () => {
  it("maps the stored ISO code to MIRA's code and name", () => {
    expect(miraCountryCode("MV")).toBe("MDV");
    expect(miraCountryName("IT")).toBe("Italy");
    expect(miraCountryCode("Maldivian")).toBe("MDV");
    expect(miraCountryCode("US")).toBe("USA");
  });

  it("reports countries MIRA does not list as their parent; unknown ones have none", () => {
    expect(miraCountryCode("XK")).toBe("XKK");
    expect(miraCountryCode("JE")).toBe("GBR");
    expect(miraCountryCode("IM")).toBe("GBR");
    expect(miraCountryCode("AX")).toBe("FIN");
    expect(miraCountryCode("MF")).toBe("FRA");
    expect(miraCountryCode("CW")).toBe("NLD");
    expect(miraCountryCode("SX")).toBe("NLD");
    expect(miraCountryCode("BQ")).toBe("NLD");
    expect(miraCountryCode("XXA")).toBeNull(); // an enterprise-added nationality
    expect(miraCountryCode(null)).toBeNull();
  });
});

describe("MIRA booking method ids", () => {
  it("match MIRA's list", () => {
    expect(BOOKING_METHOD_IDS).toEqual({ "Foreign tour operator": 1, "Local tour operator": 2, "Direct booking": 3, FIT: 4, "Online travel agent": 5 });
  });
});

describe("MIRA guest upload CSV", () => {
  it("formats dates and times as the template", () => {
    expect(miraDate(new Date(Date.UTC(2026, 7, 4)))).toBe("04/08/26");
    expect(miraTime("07:26")).toBe("7:26:00");
    expect(miraTime("14:00")).toBe("14:00:00");
    expect(miraDate(null)).toBe("");
  });

  it("writes the 18 template columns in order, one row per guest", () => {
    const rec: MiraGuestRecord = {
      externalId: "db4a3201928e", registrationNo: 1, title: "Ms", guestName: "SARAH MARIA CLARA", gender: "Female", category: 4,
      dateOfBirth: new Date(Date.UTC(2025, 4, 26)), identificationNumber: "E900001",
      nationalityCode: "ITA", nationalityName: "Italy", residenceCode: "ITA", residenceName: "Italy",
      bookingMethod: "Direct booking", bookingMethodId: 3,
      checkInDate: new Date(Date.UTC(2026, 7, 4)), checkInTime: "07:26", checkOutDate: new Date(Date.UTC(2026, 7, 15)), checkOutTime: "07:26", checkedOut: true,
      roomNo: "119", bookingReferenceNo: "BK-20260804-0009", isVip: true, arrivalFlightNo: null, departureFlightNo: null, missing: [],
    };
    const text = miraCsv([rec]).toString("utf8");
    const [header, row] = text.split("\r\n");
    expect(header).toBe(MIRA_CSV_HEADERS.join(","));
    expect(header.split(",")).toHaveLength(18);
    expect(row).toBe(
      "1,Ms,SARAH MARIA CLARA,Female,4,26/05/25,E900001,ITALY,ITALY,Direct booking,04/08/26,7:26:00,15/08/26,7:26:00,119,BK-20260804-0009,db4a3201928e,Yes"
    );
    expect(text.charCodeAt(0)).not.toBe(0xfeff); // no BOM, like the template
  });
});
