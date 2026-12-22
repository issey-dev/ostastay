import { describe, it, expect, beforeAll, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

const { prisma } = await import("@/lib/db");
const { mgisDate, mgisDateTime, normaliseBaseUrl, toGuestRequest, resultError, MGIS_UAT_URL } = await import("@/lib/mira/api");
const { syncMiraProperty, nextExternalId, needsReentry, payloadKey, MIRA_STATUS } = await import("@/lib/mira/sync");
const { removeRegistration } = await import("@/lib/green-tax-registry");
import type { MiraGuestRecord } from "@/lib/mira/guest-record";
import type { MgisGuestRequest } from "@/lib/mira/api";

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const D = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(Date.UTC(y, m, d, h, mi));

const record = (over: Partial<MiraGuestRecord> = {}): MiraGuestRecord => ({
  externalId: "reg-1", registrationNo: 7, title: "Mr", guestName: "SMITH JOHN", gender: "Male", category: 1,
  dateOfBirth: D(1992, 5, 14), identificationNumber: "P1234567",
  nationalityCode: "GBR", nationalityName: "United Kingdom", residenceCode: "GBR", residenceName: "United Kingdom",
  bookingMethod: "Local tour operator", bookingMethodId: 2,
  checkInDate: D(2026, 9, 25), checkInTime: "14:30", checkOutDate: D(2026, 9, 30), checkOutTime: "12:00", checkedOut: false,
  roomNo: "205", bookingReferenceNo: "BK-2026-00911", isVip: false, arrivalFlightNo: "Q2123", departureFlightNo: null, missing: [],
  ...over,
});

describe("MGIS GuestRequest", () => {
  it("matches MIRA's sample payload field for field", () => {
    expect(toGuestRequest(record(), { externalId: "PMS-001", miraId: null })).toEqual({
      isVIP: false, guestName: "SMITH JOHN", title: "mr", identificationNumber: "P1234567", nationality: "GBR", countryOfResidence: "GBR",
      gender: "Male", dateOfBirth: "1992-06-14T00:00:00", checkInDate: "2026-10-25T00:00:00", checkInTime: "2026-10-25T14:30:00",
      checkOutDate: null, checkOutTime: null, arrivalFlightNo: "Q2123", departureFlightNo: null, roomNo: "205",
      visaCategoryId: 1, bookingMethodsId: 2, bookingMethod: "Local tour operator", bookingReferenceNo: "BK-2026-00911",
      guestRegistrationNo: 7, miraId: null, externalId: "PMS-001", cancelRegistration: false,
    });
  });

  it("sends check-out only once the guest has left, and the category as the visa category", () => {
    const out = toGuestRequest(record({ checkedOut: true, checkOutTime: "9:05", category: 4, title: "Ms" }), { externalId: "x", miraId: "M1" });
    expect(out).toMatchObject({ checkOutDate: "2026-10-30T00:00:00", checkOutTime: "2026-10-30T09:05:00", visaCategoryId: 4, title: "ms", miraId: "M1" });
  });

  it("formats dates without a zone", () => {
    expect(mgisDate(D(2026, 0, 3))).toBe("2026-01-03T00:00:00");
    expect(mgisDateTime(D(2026, 0, 3), "07:26")).toBe("2026-01-03T07:26:00");
    expect(mgisDate(null)).toBeNull();
  });

  it("only sends the key to an https origin", () => {
    expect(normaliseBaseUrl("https://api-uat.mgis.gov.mv/swagger")).toBe(MGIS_UAT_URL);
    expect(normaliseBaseUrl("http://api-uat.mgis.gov.mv")).toBeNull();
    expect(normaliseBaseUrl("https://user:pw@example.com")).toBeNull();
    expect(normaliseBaseUrl("not a url")).toBeNull();
  });

  it("reads MIRA's per-guest errors", () => {
    expect(resultError({ isSuccess: false, errors: [{ fieldName: "nationality", errorMessage: "Invalid code" }, { errorMessage: "Duplicate" }] }))
      .toBe("nationality: Invalid code; Duplicate");
    expect(resultError({ isSuccess: false, errorCode: "E42" })).toBe("E42");
  });

  it("re-enters a guest whose name or ID number changed, under the next External Id", () => {
    const a = toGuestRequest(record(), { externalId: "r", miraId: "M" });
    expect(needsReentry(a, { ...a, roomNo: "300" })).toBe(false);
    expect(needsReentry(a, { ...a, guestName: "SMITH JON" })).toBe(true);
    expect(needsReentry(a, { ...a, identificationNumber: "p1234567" })).toBe(false); // case only
    expect(needsReentry(null, a)).toBe(false);
    expect(nextExternalId("r", "r")).toBe("r~2");
    expect(nextExternalId("r", "r~2")).toBe("r~3");
    expect(payloadKey(a)).toBe(payloadKey({ ...a, miraId: null, externalId: "other" }));
    // A copy read back from jsonb has its keys in another order.
    expect(payloadKey(a)).toBe(payloadKey(Object.fromEntries(Object.entries(a).reverse()) as unknown as MgisGuestRequest));
  });
});

describe("MIRA sync", () => {
  let enterpriseId: string;
  let propertyId: string;
  let rtId: string;
  let ratePlanId: string;
  let agentId: string;
  const sent: { guests: MgisGuestRequest[] }[] = [];
  let refuse: ((g: MgisGuestRequest) => string | null) = () => null;
  let down = false;

  // A fake MGIS, answering as UAT did (2026-12-22): POST /register one guest (201 with the
  // stored guest, or 400 with errorMessage[]), PUT /update with cancelRegistration to cancel.
  const fakeFetch = (async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Authorization")).toBe("ApiKey test-key-1234");
    if (down) return new Response("Service unavailable", { status: 503 });
    const g = JSON.parse(String(init.body)) as MgisGuestRequest;
    if (url === `${MGIS_UAT_URL}/api/v1/integration/update`) {
      expect(init.method).toBe("PUT");
      expect(g.cancelRegistration).toBe(true);
      sent.push({ guests: [g] });
      return Response.json({ ...g, cancelled: true });
    }
    expect(url).toBe(`${MGIS_UAT_URL}/api/v1/integration/register`);
    expect(init.method).toBe("POST");
    sent.push({ guests: [g] });
    const why = refuse(g);
    if (why) return Response.json({ isValid: false, errorMessage: [{ fieldName: "guestName", errorMessage: why }] }, { status: 400 });
    return Response.json({ ...g, miraId: g.miraId ?? `MIRA-${g.externalId}`, cancelled: false }, { status: g.miraId ? 200 : 201 });
  }) as unknown as typeof fetch;

  const mkGuestStay = async (opts: { complete?: boolean; arrive?: Date } = {}) => {
    const complete = opts.complete ?? true;
    const guest = await prisma.profile.create({
      data: {
        enterpriseId, profileType: "GUEST", firstName: "John", lastName: `Smith${uniq().slice(-4)}`,
        ...(complete ? {
          title: "MR", gender: "M", dateOfBirth: D(1990, 1, 1), nationality: "GB",
          documents: { create: { documentType: "PASSPORT", documentNumber: `P${uniq().slice(-7)}`, isPrimary: true } },
          addresses: { create: { type: "HOME", fullAddress: "1 High St", country: "GB", isPrimary: true } },
        } : {}),
      },
    });
    const room = await prisma.room.create({ data: { propertyId, roomTypeId: rtId, roomNumber: `R${uniq().slice(-6)}`, status: "CLEAN" } });
    const arrive = opts.arrive ?? D(2026, 11, 20);
    const out = new Date(arrive.getTime() + 3 * 86_400_000);
    const res = await prisma.reservation.create({
      data: {
        propertyId, confirmationNo: `MI-${uniq()}`, primaryGuestId: guest.upid, travelAgentId: agentId, checkInDate: arrive, checkOutDate: out,
        status: "IN_HOUSE", adults: 1, checkedInAt: new Date(arrive.getTime() + 15 * 3_600_000),
        assignments: { create: { roomTypeId: rtId, roomId: room.id, ratePlanId, startDate: arrive, endDate: out } },
      },
    });
    const no = (await prisma.guestRegistration.count({ where: { propertyId } })) + 1;
    const reg = await prisma.guestRegistration.create({
      data: { propertyId, reservationId: res.id, profileId: guest.upid, registrationNo: no, year: 2026, isPrimary: true, businessDate: arrive },
    });
    return { guest, res, reg };
  };
  const sync = () => syncMiraProperty(propertyId, { now: D(2026, 11, 22), fetchImpl: fakeFetch });

  beforeAll(async () => {
    const ent = await prisma.enterprise.create({ data: { name: "MIRA", slug: `test-mira-${uniq()}`, type: "STANDARD" } });
    enterpriseId = ent.id;
    const p = await prisma.property.create({ data: { enterpriseId, name: "MIRA Prop", code: `MI-${uniq()}`, legalName: "MIRA LLC", defaultCurrency: "USD", timeZone: "UTC", checkInTime: "14:00", checkOutTime: "12:00", businessDate: D(2026, 11, 21) } });
    propertyId = p.id;
    rtId = (await prisma.roomType.create({ data: { propertyId, name: "Std", code: "STD", maxOccupancy: 2 } })).id;
    ratePlanId = (await prisma.ratePlan.create({ data: { propertyId, code: "BAR", name: "BAR" } })).id;
    agentId = (await prisma.profile.create({ data: { enterpriseId, profileType: "TRAVEL_AGENT", firstName: "Atoll Tours", bookingMethod: "Local tour operator" } })).upid;
    await prisma.miraConnection.create({ data: { propertyId, apiKey: "test-key-1234", sendFrom: D(2026, 11, 1) } });
  });

  it("sends a complete registration once, stores MIRA's id, and skips it while nothing changes", async () => {
    const { reg } = await mkGuestStay();
    const r1 = await sync();
    expect(r1).toMatchObject({ sent: 1, failed: 0, incomplete: 0 });
    const g = sent.at(-1)!.guests[0];
    expect(g).toMatchObject({ externalId: reg.id, miraId: null, nationality: "GBR", title: "mr", gender: "Male", visaCategoryId: 1, bookingMethodsId: 2, checkOutDate: null });
    const after = await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } });
    expect(after).toMatchObject({ miraStatus: MIRA_STATUS.SENT, miraId: `MIRA-${reg.id}`, miraExternalId: reg.id, miraError: null });

    const calls = sent.length;
    const r2 = await sync();
    expect(r2).toMatchObject({ sent: 0, unchanged: 1 });
    expect(sent.length).toBe(calls); // nothing to send, no request
  });

  it("resends with MIRA's id when the stay changes (check-out)", async () => {
    const { reg, res } = await mkGuestStay();
    await sync();
    await prisma.reservation.update({ where: { id: res.id }, data: { status: "CHECKED_OUT", checkedOutAt: D(2026, 11, 23, 7, 26) } });
    const r = await sync();
    expect(r.sent).toBe(1);
    expect(sent.at(-1)!.guests[0]).toMatchObject({ externalId: reg.id, miraId: `MIRA-${reg.id}`, checkOutDate: "2026-12-23T00:00:00", checkOutTime: "2026-12-23T07:26:00" });
  });

  it("holds back an incomplete guest with the list of what is missing", async () => {
    const { reg } = await mkGuestStay({ complete: false });
    await sync();
    const row = await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } });
    expect(row.miraStatus).toBe(MIRA_STATUS.INCOMPLETE);
    expect(row.miraError).toMatch(/^Missing: Title, Gender, Date of birth/);
    expect(sent.flatMap((s) => s.guests).some((g) => g.externalId === reg.id)).toBe(false);
  });

  it("records MIRA's refusal per guest and retries on the next run", async () => {
    const { reg } = await mkGuestStay();
    refuse = (g) => (g.externalId === reg.id ? "Name does not match immigration" : null);
    expect((await sync()).failed).toBe(1);
    expect(await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } })).toMatchObject({ miraStatus: "FAILED", miraError: "guestName: Name does not match immigration" });
    refuse = () => null;
    await sync();
    expect((await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } })).miraStatus).toBe("SENT");
  });

  it("marks the guest failed when MIRA is down, without losing MIRA's id", async () => {
    const { reg, res } = await mkGuestStay();
    await sync();
    await prisma.reservation.update({ where: { id: res.id }, data: { status: "CHECKED_OUT", checkedOutAt: D(2026, 11, 23, 8) } });
    down = true;
    await sync();
    down = false;
    const row = await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } });
    expect(row).toMatchObject({ miraStatus: "FAILED", miraId: `MIRA-${reg.id}` });
    expect(row.miraError).toMatch(/503/);
  });

  it("cancels and re-registers when the name changes (MIRA can't edit it)", async () => {
    const { reg, guest } = await mkGuestStay();
    await sync();
    await prisma.profile.update({ where: { upid: guest.upid }, data: { firstName: "Jonathan" } });
    const before = sent.length;
    await sync(); // cancels the old record first (freeing its Reg No), then registers id~2
    const run = sent.slice(before).flatMap((s) => s.guests);
    expect(run.map((g) => [g.externalId, g.cancelRegistration])).toEqual([[reg.id, true], [`${reg.id}~2`, false]]);
    expect(run[0]).toMatchObject({ miraId: `MIRA-${reg.id}` });
    expect(run[1]).toMatchObject({ miraId: null });
    expect(await prisma.miraCancellation.count({ where: { propertyId, externalId: reg.id, doneAt: null } })).toBe(0);
    expect(await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } })).toMatchObject({ miraExternalId: `${reg.id}~2`, miraId: `MIRA-${reg.id}~2` });
  });

  it("cancels at MIRA a registration removed in the Hub", async () => {
    const { reg } = await mkGuestStay();
    await sync();
    await removeRegistration({ propertyId, registrationId: reg.id, reason: "Wrong guest registered", userId: "u-mira" });
    expect(await prisma.miraCancellation.count({ where: { propertyId, externalId: reg.id, doneAt: null } })).toBe(1);
    await sync();
    expect(sent.flatMap((s) => s.guests).find((g) => g.externalId === reg.id && g.cancelRegistration)).toMatchObject({ miraId: `MIRA-${reg.id}` });
    expect(await prisma.miraCancellation.count({ where: { propertyId, externalId: reg.id, doneAt: null } })).toBe(0);
  });

  it("waits for a check-in still ahead (MIRA refuses one in the future)", async () => {
    const { reg } = await mkGuestStay({ arrive: D(2026, 11, 23) });
    const r = await sync();
    expect(sent.flatMap((s) => s.guests).some((g) => g.externalId === reg.id)).toBe(false);
    expect(r.summary).toMatch(/not checked in yet/);
    expect((await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } })).miraStatus).toBeNull();
  });

  it("does not send stays that ended before the send-from date", async () => {
    const { reg } = await mkGuestStay({ arrive: D(2026, 10, 20) }); // out 23 Nov, before 1 Dec
    await sync();
    expect(sent.flatMap((s) => s.guests).some((g) => g.externalId === reg.id)).toBe(false);
    expect((await prisma.guestRegistration.findUniqueOrThrow({ where: { id: reg.id } })).miraStatus).toBeNull();
  });
});
