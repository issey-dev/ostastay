import { prisma } from "@/lib/db";
import { greenTaxCategoryOn, type GreenTaxCategory } from "@/lib/green-tax-exemption";
import { BOOKING_METHOD_IDS, bookingMethodFor, isBookingMethod, localTime, sheetGuestName } from "@/lib/green-tax-sheet";
import { genderLabel, titleLabel } from "@/lib/guest-lists";
import { miraCountryCode, miraCountryName } from "@/lib/mira/countries";

// One guest registration as MIRA wants it — the single source for both ways MIRA takes
// registrations (owner, 2026-12-21, DECISIONS "MIRA guest registration"): the CSV upload
// (MIRA's "GuestUploadTemplate", see mira/csv.ts) and its API (GuestRequest). Same selection
// as the Green Tax Report: every registered guest with at least one night in the period.

export type MiraGuestRecord = {
  /** Our GuestRegistration id — MIRA's "External Id". */
  externalId: string;
  registrationNo: number;
  /** "Mr" | "Mrs" | "Ms", or null when the profile has none. */
  title: string | null;
  /** LAST FIRST MIDDLE, upper case. */
  guestName: string;
  /** "Male" | "Female", or null. */
  gender: string | null;
  /** The Green Tax category, 1 to 4 — sent to the API as visaCategoryId (MIRA's "visa category"). */
  category: GreenTaxCategory;
  dateOfBirth: Date | null;
  identificationNumber: string | null;
  nationalityCode: string | null;
  nationalityName: string | null;
  residenceCode: string | null;
  residenceName: string | null;
  bookingMethod: string | null;
  bookingMethodId: number | null;
  checkInDate: Date;
  /** "HH:mm", property time. */
  checkInTime: string;
  /** The actual check-out once the guest has left, else the booked departure (the CSV's rule). */
  checkOutDate: Date;
  checkOutTime: string;
  /** The guest has checked out: the API leaves check-out empty until then (MGIS keeps the stay open). */
  checkedOut: boolean;
  roomNo: string | null;
  bookingReferenceNo: string;
  isVip: boolean;
  arrivalFlightNo: string | null;
  departureFlightNo: string | null;
  /** What MIRA needs that the record lacks — an empty list means it can be submitted. */
  missing: string[];
};

const first = <T>(xs: (T | null | undefined)[]) => xs.find((x) => x != null && x !== "") ?? null;

/**
 * Records for a period (every registered guest with a night in it), or, with `ids`, for those
 * registrations only (the API sync).
 */
export async function miraGuestRecords(
  propertyId: string,
  range: { gte: Date; lt: Date } | { ids: string[] },
): Promise<MiraGuestRecord[]> {
  const [property, settings] = await Promise.all([
    prisma.property.findUniqueOrThrow({ where: { id: propertyId }, select: { timeZone: true, checkInTime: true, checkOutTime: true } }),
    prisma.propertySettings.findUnique({ where: { propertyId }, select: { greenTaxExemptAge: true } }),
  ]);
  const infantAge = settings?.greenTaxExemptAge ?? 2;

  const regs = await prisma.guestRegistration.findMany({
    where: "ids" in range
      ? { propertyId, id: { in: range.ids } }
      : { propertyId, reservation: { checkInDate: { lt: range.lt }, checkOutDate: { gt: range.gte } } },
    include: {
      profile: {
        select: {
          title: true, firstName: true, middleName: true, lastName: true, gender: true, dateOfBirth: true,
          nationality: true, greenTaxCategory: true, vipLevel: true,
          // The reported identification: the primary document, else the earliest added.
          documents: { select: { documentType: true, documentNumber: true }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], take: 1 },
          addresses: { select: { country: true }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], take: 1 },
        },
      },
      reservation: {
        select: {
          confirmationNo: true, status: true, checkInDate: true, checkOutDate: true, checkedInAt: true, checkedOutAt: true,
          travelAgent: { select: { bookingMethod: true } },
          sourceProfile: { select: { bookingMethod: true } },
          assignments: {
            select: { startDate: true, room: { select: { roomNumber: true } }, roomType: { select: { isPseudo: true } } },
            orderBy: { startDate: "asc" },
          },
          transports: { select: { direction: true, carrierCode: true } },
          transportBookings: {
            where: { status: { not: "CANCELLED" } },
            select: { direction: true, flightNo: true },
            orderBy: { serviceDate: "asc" },
          },
        },
      },
    },
    orderBy: [{ year: "asc" }, { registrationNo: "asc" }],
  });

  return regs.map((r) => {
    const { profile: p, reservation: res } = r;
    const doc = p.documents[0];
    const method = bookingMethodFor(res.travelAgent, res.sourceProfile);
    // An actual check-out carries its own date and time; otherwise the booked departure at
    // the property's standard check-out time (same rule as the Green Tax Report).
    const out = res.status === "CHECKED_OUT" && res.checkedOutAt ? res.checkedOutAt : null;
    // The room on the arrival night; a later real room if the first night has none.
    const rooms = res.assignments.filter((a) => a.room && !a.roomType.isPseudo);
    const room = rooms.find((a) => a.startDate.getTime() <= res.checkInDate.getTime()) ?? rooms[0];
    // Flights: the transportation booking's flight number, else the reservation's own
    // pickup / drop-off carrier code.
    const flight = (bookingDir: string, resDir: string) =>
      first([
        ...res.transportBookings.filter((t) => t.direction === bookingDir).map((t) => t.flightNo?.trim()),
        ...res.transports.filter((t) => t.direction === resDir).map((t) => t.carrierCode?.trim()),
      ]);
    const residence = p.addresses[0]?.country ?? null;

    const record: MiraGuestRecord = {
      externalId: r.id,
      registrationNo: r.registrationNo,
      title: titleLabel(p.title),
      guestName: sheetGuestName(p),
      gender: genderLabel(p.gender),
      category: greenTaxCategoryOn(p, res.checkInDate, infantAge),
      dateOfBirth: p.dateOfBirth,
      identificationNumber: doc?.documentNumber ?? null,
      nationalityCode: miraCountryCode(p.nationality),
      nationalityName: miraCountryName(p.nationality),
      residenceCode: miraCountryCode(residence),
      residenceName: miraCountryName(residence),
      bookingMethod: method,
      bookingMethodId: method && isBookingMethod(method) ? BOOKING_METHOD_IDS[method] : null,
      checkInDate: res.checkInDate,
      checkInTime: res.checkedInAt ? localTime(res.checkedInAt, property.timeZone) : property.checkInTime,
      // en-CA renders YYYY-MM-DD, which Date parses as that UTC midnight.
      checkOutDate: out ? new Date(out.toLocaleDateString("en-CA", { timeZone: property.timeZone })) : res.checkOutDate,
      checkOutTime: out ? localTime(out, property.timeZone) : property.checkOutTime,
      checkedOut: !!out,
      roomNo: room?.room?.roomNumber ?? null,
      bookingReferenceNo: res.confirmationNo,
      isVip: !!p.vipLevel,
      arrivalFlightNo: flight("PICKUP", "PICKUP"),
      departureFlightNo: flight("DROP_OFF", "DROPOFF"),
      missing: [],
    };
    record.missing = [
      !record.title && "Title",
      !record.gender && "Gender",
      !record.dateOfBirth && "Date of birth",
      !record.identificationNumber && "Identification No.",
      !record.nationalityCode && (p.nationality ? "Nationality (no MIRA code)" : "Nationality"),
      !record.residenceCode && (residence ? "Country of residence (no MIRA code)" : "Country of residence"),
      !record.bookingMethod && "Booking method",
      !record.roomNo && "Room No.",
    ].filter((x): x is string => !!x);
    return record;
  });
}
