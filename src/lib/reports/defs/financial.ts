import { prisma } from "@/lib/db";
import { dayRange, rangeBounds } from "@/lib/reports/params";
import { guestName, propertyOrThrow, guestSelect } from "@/lib/reports/defs/_shared";
import { summarizeShiftPayments, expectedCashForShift } from "@/lib/shift-summary";
import type { ReportDef, ReportResult, ReportGroup } from "@/lib/reports/types";
import { LINE_BUCKET_INCLUDE, lineReportBucket, reportBucketLabel, isLevyLine } from "@/lib/posting/report-bucket";
import { countryNameFor } from "@/lib/countries";
import { bookingMethodFor, isStayBasis, localTime, meetsMinStay, sheetGuestName } from "@/lib/green-tax-sheet";
import { greenTaxCategoryOn } from "@/lib/green-tax-exemption";
import { normalizeGender, normalizeTitle } from "@/lib/guest-lists";
import { renderGreenTaxXlsx } from "@/lib/reports/render/green-tax-xlsx";
import { miraGuestRecords, type MiraGuestRecord } from "@/lib/mira/guest-record";
import { miraCsv } from "@/lib/mira/csv";

const fmtDay = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// ─── Transaction Journal ────────────────────────────────────────────────────
const journal: ReportDef = {
  key: "fin-transaction-journal",
  module: "FINANCIAL",
  name: "Transaction Journal",
  description: "Every charge and payment posted on the selected business date.",
  insights: {
    kpis: [
      { label: "Entries", agg: "count" },
      { label: "Charges", agg: "count", where: { column: "kind", equals: ["Charge"] } },
      { label: "Payments", agg: "count", where: { column: "kind", equals: ["Payment"] } },
      { label: "Net (charges less payments)", agg: "sum", column: "amount", fromTotals: true, format: "currency" },
    ],
    visuals: [
      { type: "donut", title: "Entry types", by: "kind", centerLabel: "entries" },
      { type: "ranked", title: "Most used codes", by: "code", top: 8 },
    ],
  },
  params: [{ key: "date", label: "Business date", type: "date", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const date = rc.params.date as Date;
    const { gte, lt } = dayRange(date);

    const charges = await prisma.folioLineItem.findMany({
      where: { folio: { propertyId }, date: { gte, lt } },
      include: { chargeCode: { select: { code: true } }, folio: { select: { folioNumber: true, reservation: { select: { id: true, confirmationNo: true } } } } },
      orderBy: { createdAt: "asc" },
    });
    const payments = await prisma.payment.findMany({
      where: { folio: { propertyId }, shift: { businessDate: gte } },
      include: { paymentMethod: { select: { name: true } }, folio: { select: { folioNumber: true, reservation: { select: { id: true, confirmationNo: true } } } } },
      orderBy: { createdAt: "asc" },
    });

    const rows = [
      ...charges.map((c) => ({
        _t: c.createdAt.getTime(),
        kind: c.isVoid ? "Void" : "Charge",
        resId: c.folio.reservation?.id ?? null,
        ref: c.folio.reservation?.confirmationNo ?? `Folio ${c.folio.folioNumber}`,
        detail: c.description,
        code: c.chargeCode?.code ?? "",
        amount: c.isVoid ? 0 : c.amount + c.taxAmount + (c.serviceChargeAmount || 0),
      })),
      ...payments.map((p) => ({
        _t: p.createdAt.getTime(),
        kind: p.isRefund ? "Refund" : "Payment",
        resId: p.folio.reservation?.id ?? null,
        ref: p.folio.reservation?.confirmationNo ?? `Folio ${p.folio.folioNumber}`,
        detail: p.paymentMethod.name,
        code: "",
        amount: -(p.isRefund ? -p.amount : p.amount),
      })),
    ].sort((a, b) => a._t - b._t);

    const chargeTotal = charges.reduce((s, c) => (c.isVoid ? s : s + c.amount + c.taxAmount + (c.serviceChargeAmount || 0)), 0);
    const payTotal = payments.reduce((s, p) => s + (p.isRefund ? -p.amount : p.amount), 0);
    return {
      title: "Transaction Journal",
      subtitle: `${fmtDay(gte)} — ${charges.length} charge(s), ${payments.length} payment(s)`,
      columns: [
        { key: "kind", label: "Type", width: 0.8 },
        { key: "ref", label: "Reference", width: 1.2, link: { to: "reservation", idKey: "resId" } },
        { key: "detail", label: "Detail", width: 2 },
        { key: "code", label: "Code", width: 0.8 },
        { key: "amount", label: "Amount", width: 1, format: "currency" },
      ],
      rows: rows.map(({ _t, ...r }) => r),
      totals: { detail: `Charges ${round2(chargeTotal)} · Payments ${round2(payTotal)}`, amount: round2(chargeTotal - payTotal) },
    };
  },
};

// ─── Cashier Summary ────────────────────────────────────────────────────────
const cashierSummary: ReportDef = {
  key: "fin-cashier-summary",
  module: "FINANCIAL",
  name: "Cashier Summary",
  description: "Collections by cashier and payment method for the selected business date.",
  insights: {
    kpis: [
      { label: "Received", agg: "sum", column: "received", format: "currency" },
      { label: "Refunded", agg: "sum", column: "refunded", format: "currency", tone: "danger" },
      { label: "Net", agg: "sum", column: "net", fromTotals: true, format: "currency", tone: "success" },
    ],
    visuals: [
      { type: "donut", title: "Received by method", by: "method", value: "received", format: "currency", centerLabel: "received" },
      { type: "ranked", title: "Net by cashier", by: "$group", value: "net", format: "currency" },
    ],
  },
  params: [{ key: "date", label: "Business date", type: "date", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const date = rc.params.date as Date;
    const { gte } = dayRange(date);
    const shifts = await prisma.cashierShift.findMany({
      where: { propertyId, businessDate: gte },
      include: { payments: { include: { paymentMethod: { select: { name: true, type: true } } } }, paidOuts: true, currencyExchanges: true, property: { select: { defaultCurrency: true } } },
    });
    const userIds = Array.from(new Set(shifts.map((s) => s.userId)));
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true } });
    const userName = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName ?? ""}`.trim()]));

    const groups: ReportGroup[] = [];
    let grandNet = 0;
    for (const s of shifts) {
      const { byMethod } = summarizeShiftPayments(s.payments);
      const expected = expectedCashForShift(s.openingFloat, s.payments, s.paidOuts, s.currencyExchanges, s.property?.defaultCurrency ?? null);
      const net = byMethod.reduce((x, m) => x + m.net, 0);
      grandNet += net;
      groups.push({
        label: `${userName.get(s.userId) ?? "Cashier"} — expected cash ${round2(expected)}`,
        rows: byMethod.map((m) => ({ method: m.method, received: round2(m.received), refunded: round2(m.refunded), net: round2(m.net) })),
        subtotals: { received: round2(byMethod.reduce((x, m) => x + m.received, 0)), refunded: round2(byMethod.reduce((x, m) => x + m.refunded, 0)), net: round2(net) },
      });
    }
    return {
      title: "Cashier Summary",
      subtitle: `${fmtDay(gte)} — ${shifts.length} shift(s)`,
      columns: [
        { key: "method", label: "Method", width: 1.6 },
        { key: "received", label: "Received", width: 1, format: "currency" },
        { key: "refunded", label: "Refunded", width: 1, format: "currency" },
        { key: "net", label: "Net", width: 1, format: "currency" },
      ],
      groups,
      totals: { method: "All cashiers", net: round2(grandNet) },
    };
  },
};

// ─── Outlet Sales ───────────────────────────────────────────────────────────
const outletSales: ReportDef = {
  key: "fin-outlet-sales",
  module: "FINANCIAL",
  name: "Outlet Sales",
  description: "Revenue posted through each outlet over the selected date range.",
  insights: {
    kpis: [
      { label: "Total sales", agg: "sum", column: "total", fromTotals: true, format: "currency" },
      { label: "Net of tax", agg: "sum", column: "net", fromTotals: true, format: "currency" },
      { label: "Postings", agg: "sum", column: "count", fromTotals: true },
    ],
    visuals: [
      { type: "ranked", title: "Sales by outlet", by: "outlet", value: "total", format: "currency" },
      { type: "donut", title: "Share of sales", by: "outlet", value: "total", format: "currency", centerLabel: "sales" },
    ],
  },
  params: [
    { key: "range", label: "Date range", type: "dateRange", required: true, defaultToday: true },
    { key: "outletIds", label: "Outlets", type: "multiSelect", optionSource: "outlets" },
  ],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const outletIds = (rc.params.outletIds as string[]) ?? [];
    const lines = await prisma.folioLineItem.findMany({
      where: { folio: { propertyId }, outletId: outletIds.length ? { in: outletIds } : { not: null }, isVoid: false, date: { gte, lt } },
      include: { outlet: { select: { name: true } } },
    });
    const byOutlet = new Map<string, { outlet: string; count: number; net: number; tax: number; serviceCharge: number; total: number }>();
    for (const li of lines) {
      const key = li.outlet?.name ?? "—";
      const row = byOutlet.get(key) ?? { outlet: key, count: 0, net: 0, tax: 0, serviceCharge: 0, total: 0 };
      row.count += 1;
      row.net += li.amount;
      row.tax += li.taxAmount;
      row.serviceCharge += li.serviceChargeAmount || 0;
      row.total += li.amount + li.taxAmount + (li.serviceChargeAmount || 0);
      byOutlet.set(key, row);
    }
    const rows = Array.from(byOutlet.values())
      .map((r) => ({ ...r, net: round2(r.net), tax: round2(r.tax), serviceCharge: round2(r.serviceCharge), total: round2(r.total) }))
      .sort((a, b) => b.total - a.total);
    return {
      title: "Outlet Sales",
      subtitle: `${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))}`,
      columns: [
        { key: "outlet", label: "Outlet", width: 1.6 },
        { key: "count", label: "Postings", width: 0.8, format: "number" },
        { key: "net", label: "Net", width: 1, format: "currency" },
        { key: "serviceCharge", label: "Service Chg", width: 1, format: "currency" },
        { key: "tax", label: "GST", width: 0.9, format: "currency" },
        { key: "total", label: "Total", width: 1, format: "currency" },
      ],
      rows,
      totals: {
        net: round2(rows.reduce((s, r) => s + r.net, 0)),
        serviceCharge: round2(rows.reduce((s, r) => s + r.serviceCharge, 0)),
        tax: round2(rows.reduce((s, r) => s + r.tax, 0)),
        total: round2(rows.reduce((s, r) => s + r.total, 0)),
      },
    };
  },
};

// ─── Folio Tax (all taxes) ──────────────────────────────────────────────────
// Service charge and GST are stored separately (serviceChargeAmount / taxAmount);
// Green Tax is its own GTX-coded line. This report sums each bucket over the range.
const folioTax: ReportDef = {
  key: "fin-folio-tax",
  module: "FINANCIAL",
  name: "Folio Tax",
  description: "Service charge, GST and Green Tax posted, grouped by charge category.",
  insights: {
    kpis: [
      { label: "Total tax", agg: "sum", column: "totalTax", fromTotals: true, format: "currency" },
      { label: "GST", agg: "sum", column: "gst", fromTotals: true, format: "currency" },
      { label: "Service charge", agg: "sum", column: "serviceCharge", fromTotals: true, format: "currency" },
      { label: "Green tax", agg: "sum", column: "greenTax", fromTotals: true, format: "currency" },
    ],
    visuals: [{ type: "ranked", title: "Tax by charge category", by: "category", value: "totalTax", format: "currency", top: 8 }],
  },
  params: [{ key: "range", label: "Date range", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const lines = await prisma.folioLineItem.findMany({
      where: { folio: { propertyId }, isVoid: false, date: { gte, lt } },
      include: LINE_BUCKET_INCLUDE,
    });
    const byCat = new Map<string, { category: string; base: number; serviceCharge: number; gst: number; greenTax: number }>();
    for (const li of lines) {
      // A levy (postingType TAX) is reported in its own bucket and never contributes to
      // the GST base — that used to be a hardcoded `code === "GTX"` test. Service Charge
      // and GST lines, by contrast, report under the revenue that earned them
      // (lineReportBucket), so a per-group tax code doesn't detach tax from its source.
      const isGtx = isLevyLine(li.chargeCode);
      const cat = isGtx ? "GREEN_TAX" : lineReportBucket(li);
      const row = byCat.get(cat) ?? { category: isGtx ? "Green Tax" : reportBucketLabel(cat), base: 0, serviceCharge: 0, gst: 0, greenTax: 0 };
      if (isGtx) row.greenTax += li.amount;
      else { row.base += li.amount; row.serviceCharge += li.serviceChargeAmount || 0; row.gst += li.taxAmount; }
      byCat.set(cat, row);
    }
    const rows = Array.from(byCat.values())
      .map((r) => ({ ...r, base: round2(r.base), serviceCharge: round2(r.serviceCharge), gst: round2(r.gst), greenTax: round2(r.greenTax), totalTax: round2(r.serviceCharge + r.gst + r.greenTax) }))
      .sort((a, b) => b.totalTax - a.totalTax);
    return {
      title: "Folio Tax",
      subtitle: `${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))}`,
      columns: [
        { key: "category", label: "Category", width: 1.4 },
        { key: "base", label: "Net", width: 1, format: "currency" },
        { key: "serviceCharge", label: "Service Chg", width: 1, format: "currency" },
        { key: "gst", label: "GST", width: 0.9, format: "currency" },
        { key: "greenTax", label: "Green Tax", width: 1, format: "currency" },
        { key: "totalTax", label: "Total Tax", width: 1, format: "currency" },
      ],
      rows,
      totals: {
        base: round2(rows.reduce((s, r) => s + r.base, 0)),
        serviceCharge: round2(rows.reduce((s, r) => s + r.serviceCharge, 0)),
        gst: round2(rows.reduce((s, r) => s + r.gst, 0)),
        greenTax: round2(rows.reduce((s, r) => s + r.greenTax, 0)),
        totalTax: round2(rows.reduce((s, r) => s + r.totalTax, 0)),
      },
    };
  },
};

// ─── Green Tax Report (MIRA Green Tax information sheet) ─────────────────────
// One row per GuestRegistration in MIRA's GRTInfoSheet25.1 layout — the columns, order
// and codes of the government submission. The Excel export writes the exact sheet (see
// render/green-tax-xlsx.ts); category and booking-method rules live in green-tax-sheet.ts.
const greenTax: ReportDef = {
  key: "fin-green-tax",
  module: "FINANCIAL",
  name: "Green Tax Report",
  description: "MIRA Green Tax information sheet — every registered guest who stayed in the period, by registration number.",
  insights: {
    kpis: [
      { label: "Guest records", agg: "count" },
      { label: "Nationalities", agg: "distinct", column: "nationality" },
    ],
  },
  params: [{ key: "range", label: "Stayed between", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const [property, settings] = await Promise.all([
      prisma.property.findUniqueOrThrow({ where: { id: propertyId }, select: { timeZone: true, checkInTime: true, checkOutTime: true } }),
      prisma.propertySettings.findUnique({ where: { propertyId }, select: { greenTaxExemptAge: true } }),
    ]);
    const infantAge = settings?.greenTaxExemptAge ?? 2;

    const regs = await prisma.guestRegistration.findMany({
      // Filed monthly by STAY date: everyone in house for at least one night of the period
      // (arrived before it ends, departs after it starts), so a stay-over carried in from
      // the previous month appears with its earlier number — the month's list skips
      // numbers while the year's sequence itself has none. An early check-out moves
      // checkOutDate to the actual day, so the booking's dates are the real stay.
      where: { propertyId, reservation: { checkInDate: { lt }, checkOutDate: { gt: gte } } },
      include: {
        profile: {
          select: {
            firstName: true, middleName: true, lastName: true, dateOfBirth: true, nationality: true, greenTaxCategory: true,
            documents: { select: { documentNumber: true }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
          },
        },
        reservation: {
          select: {
            status: true, checkInDate: true, checkOutDate: true, checkedInAt: true, checkedOutAt: true,
            travelAgent: { select: { bookingMethod: true } },
            sourceProfile: { select: { bookingMethod: true } },
          },
        },
      },
      orderBy: [{ year: "asc" }, { registrationNo: "asc" }],
    });

    const missing = { id: 0, dob: 0, nationality: 0, bookingMethod: 0 };
    const rows = regs.map((r) => {
      const { profile: p, reservation: res } = r;
      const idNo = p.documents[0]?.documentNumber ?? "";
      const bookingMethod = bookingMethodFor(res.travelAgent, res.sourceProfile);
      if (!idNo) missing.id++;
      if (!p.dateOfBirth) missing.dob++;
      if (!p.nationality) missing.nationality++;
      if (!bookingMethod) missing.bookingMethod++;
      // An actual check-out carries its own date and time; otherwise the booked
      // departure at the property's standard check-out time.
      const out = res.status === "CHECKED_OUT" && res.checkedOutAt ? res.checkedOutAt : null;
      return {
        regNo: r.registrationNo,
        guest: sheetGuestName(p),
        category: greenTaxCategoryOn(p, res.checkInDate, infantAge),
        dob: p.dateOfBirth,
        idNo,
        nationality: (countryNameFor(p.nationality) ?? "").toUpperCase(),
        bookingMethod: bookingMethod ?? "",
        checkInDate: res.checkInDate,
        checkInTime: res.checkedInAt ? localTime(res.checkedInAt, property.timeZone) : property.checkInTime,
        // en-CA renders YYYY-MM-DD, which Date parses as that UTC midnight.
        checkOutDate: out ? new Date(out.toLocaleDateString("en-CA", { timeZone: property.timeZone })) : res.checkOutDate,
        checkOutTime: out ? localTime(out, property.timeZone) : property.checkOutTime,
      };
    });

    const gaps = [
      missing.bookingMethod && `${missing.bookingMethod} without a booking method (set it on the agent or source profile)`,
      missing.id && `${missing.id} without an identification no.`,
      missing.dob && `${missing.dob} without a date of birth`,
      missing.nationality && `${missing.nationality} without a nationality`,
    ].filter(Boolean);
    return {
      title: "Green Tax Report",
      subtitle: `Stayed ${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))} — ${rows.length} guest(s)`,
      note:
        "Category: 1 Subject to Green Tax · 2 Maldivian · 3 Not subject (other than Maldivians) · 4 Infant (under " + infantAge + ")." +
        (gaps.length ? ` Incomplete for MIRA: ${gaps.join("; ")}.` : ""),
      columns: [
        { key: "regNo", label: "Guest Registration No.", width: 0.8, format: "number" },
        { key: "guest", label: "Name of Guest", width: 1.8 },
        { key: "category", label: "Category", width: 0.6, format: "number", align: "center" },
        { key: "dob", label: "Date of birth", width: 0.9, format: "date" },
        { key: "idNo", label: "Identification No.", width: 1 },
        { key: "nationality", label: "Nationality", width: 1 },
        { key: "bookingMethod", label: "Booking Method", width: 1.1 },
        { key: "checkInDate", label: "Check-in Date", width: 0.9, format: "date" },
        { key: "checkInTime", label: "Check-in Time", width: 0.6 },
        { key: "checkOutDate", label: "Check-out Date", width: 0.9, format: "date" },
        { key: "checkOutTime", label: "Check-out Time", width: 0.6 },
      ],
      rows,
    };
  },
  renderXlsx: renderGreenTaxXlsx,
};

// ─── Missing Profile Information (Green Tax sheet readiness) ─────────────────
// Everything that would make the MIRA Green Tax sheet for the period incomplete, by
// severity: HIGH — a guest who should carry a Reg No has none, or a number of the year is
// skipped; MEDIUM — no identification no., date of birth, nationality, title or gender; LOW — the booking
// has a Travel Agent/Company account whose Booking Method isn't set. Same "stayed between"
// selection as the Green Tax Report. Guests the sheet leaves out by rule (PM room, stay
// under 12 hours) are not checked. Identification is the primary document, else the
// earliest added — the same one the sheet prints.
const greenTaxMissing: ReportDef = {
  key: "fin-green-tax-missing",
  module: "FINANCIAL",
  name: "Missing Profile Information",
  description: "Guests whose Green Tax sheet data is incomplete — missing or skipped Reg No, ID, date of birth, nationality, title, gender, booking method.",
  insights: {
    kpis: [
      { label: "Issues to fix", agg: "count", tone: "danger" },
      { label: "Reservations affected", agg: "distinct", column: "conf" },
    ],
    visuals: [{ type: "ranked", title: "Most common issues", by: "issue", top: 6 }],
  },
  params: [{ key: "range", label: "Stayed between", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const [property, settings] = await Promise.all([
      prisma.property.findUniqueOrThrow({ where: { id: propertyId }, select: { timeZone: true, checkInTime: true, checkOutTime: true } }),
      prisma.propertySettings.findUnique({ where: { propertyId }, select: { greenTaxStayBasis: true } }),
    ]);
    const basis = isStayBasis(settings?.greenTaxStayBasis) ? settings.greenTaxStayBasis : "ACTUAL";

    const reservations = await prisma.reservation.findMany({
      where: { propertyId, status: { in: ["IN_HOUSE", "CHECKED_OUT"] }, checkInDate: { lt }, checkOutDate: { gt: gte } },
      select: {
        id: true, confirmationNo: true, status: true, checkInDate: true, checkOutDate: true, checkedInAt: true, checkedOutAt: true,
        primaryGuestId: true,
        travelAgent: { select: { firstName: true, lastName: true, companyName: true, profileType: true, bookingMethod: true } },
        sourceProfile: { select: { firstName: true, lastName: true, companyName: true, profileType: true, bookingMethod: true } },
        assignments: { select: { roomType: { select: { name: true, isPseudo: true } } } },
        accompanyingGuests: { select: { profileId: true }, orderBy: { createdAt: "asc" } },
        guestRegistrations: { select: { profileId: true, registrationNo: true, year: true } },
      },
      orderBy: [{ checkInDate: "asc" }, { checkedInAt: "asc" }],
    });
    const profileIds = [...new Set(reservations.flatMap((r) => [r.primaryGuestId, ...r.accompanyingGuests.map((a) => a.profileId)]))];
    const profiles = new Map(
      (await prisma.profile.findMany({
        where: { upid: { in: profileIds } },
        select: {
          upid: true, firstName: true, middleName: true, lastName: true, dateOfBirth: true, nationality: true, title: true, gender: true,
          documents: { select: { documentNumber: true }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], take: 1 },
        },
      })).map((p) => [p.upid, p])
    );

    type Row = Record<string, unknown> & { regNo: number | null };
    const high: Row[] = [], medium: Row[] = [], low: Row[] = [];

    for (const res of reservations) {
      const roomTypes = [...new Set(res.assignments.filter((a) => !a.roomType.isPseudo).map((a) => a.roomType.name))];
      // Left off the sheet by rule — nothing to complete.
      if (!roomTypes.length || !meetsMinStay(res, property, basis)) continue;
      const ta = res.travelAgent;
      const src = res.sourceProfile;
      const method = bookingMethodFor(ta, src);
      const guestIds = [...new Set([res.primaryGuestId, ...res.accompanyingGuests.map((a) => a.profileId)])];
      for (const upid of guestIds) {
        const p = profiles.get(upid);
        if (!p) continue;
        const reg = res.guestRegistrations.find((g) => g.profileId === upid);
        const base = {
          regNo: reg?.registrationNo ?? null,
          guest: sheetGuestName(p),
          resId: res.id,
          conf: res.confirmationNo,
          roomType: roomTypes.join(", "),
          travelAgent: ta ? guestName(ta) : "",
          idNo: p.documents[0]?.documentNumber ?? "",
          dob: p.dateOfBirth,
          nationality: (countryNameFor(p.nationality) ?? "").toUpperCase(),
          bookingMethod: method ?? "",
          checkInDate: res.checkInDate,
          checkOutDate: res.checkOutDate,
        };
        if (!reg) high.push({ ...base, issue: "No Reg No assigned" });
        const gaps = [
          !base.idNo && "Identification No.",
          !p.dateOfBirth && "Date of birth",
          !p.nationality && "Nationality",
          !normalizeTitle(p.title) && "Title",
          !normalizeGender(p.gender) && "Gender",
        ].filter(Boolean);
        if (gaps.length) medium.push({ ...base, issue: `Missing ${gaps.join(", ")}` });
        if (!method) low.push({ ...base, issue: `Booking Method not set on ${guestName((ta ?? src)!)}` });
      }
    }

    // Skipped numbers: every number below the highest one the period's sheet prints (the
    // Green Tax Report's own selection) must exist in its year.
    const periodMax = await prisma.guestRegistration.groupBy({
      by: ["year"],
      where: { propertyId, reservation: { checkInDate: { lt }, checkOutDate: { gt: gte } } },
      _max: { registrationNo: true },
    });
    for (const { year, _max } of periodMax) {
      const maxNo = _max.registrationNo ?? 0;
      const taken = new Set(
        (await prisma.guestRegistration.findMany({ where: { propertyId, year, registrationNo: { lte: maxNo } }, select: { registrationNo: true } }))
          .map((r) => r.registrationNo)
      );
      for (let n = 1; n < maxNo; n++) {
        if (!taken.has(n)) high.push({ regNo: n, guest: "—", issue: `Reg No ${n} (${year}) skipped — no guest holds it` });
      }
    }

    const byRegNo = (a: Row, b: Row) => (a.regNo ?? Infinity) - (b.regNo ?? Infinity);
    const groups = [
      { label: `High — Reg No missing or skipped (${high.length})`, rows: high.sort(byRegNo) },
      { label: `Medium — ID, date of birth, nationality, title or gender missing (${medium.length})`, rows: medium.sort(byRegNo) },
      { label: `Low — Booking Method not set on the account (${low.length})`, rows: low.sort(byRegNo) },
    ].filter((g) => g.rows.length);
    const total = high.length + medium.length + low.length;
    return {
      title: "Missing Profile Information",
      subtitle: `Stayed ${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))} — ${total ? `${total} issue(s)` : "nothing missing"}`,
      note: "Checks everything the MIRA Green Tax sheet needs. Guests left off the sheet by rule (PM room, stay under 12 hours) are not listed. Identification is the guest's primary document.",
      columns: [
        { key: "regNo", label: "Reg No", width: 0.6, format: "number" },
        { key: "guest", label: "Name of Guest", width: 1.5 },
        { key: "issue", label: "Issue", width: 1.8 },
        { key: "conf", label: "Confirmation", width: 0.9, link: { to: "reservation", idKey: "resId" } },
        { key: "roomType", label: "Room Type", width: 0.9 },
        { key: "travelAgent", label: "Travel Agent", width: 1.1 },
        { key: "idNo", label: "Identification No.", width: 1 },
        { key: "dob", label: "Date of birth", width: 0.9, format: "date" },
        { key: "nationality", label: "Nationality", width: 1 },
        { key: "bookingMethod", label: "Booking Method", width: 1 },
        { key: "checkInDate", label: "Check-in", width: 0.9, format: "date" },
        { key: "checkOutDate", label: "Check-out", width: 0.9, format: "date" },
      ],
      groups,
    };
  },
};

// ─── GST Report (one line per invoice, for the MIRA GST return) ─────────────
// An invoice is a folio with posted charges, dated the day it was settled: a stay's
// folio on the reservation's departure date (an early check-out has already moved
// checkOutDate to the actual day), a walk-in / non-stay folio on the business date it
// was closed. Only final bills — a stay still in house, or an open walk-in bill, has no
// invoice yet.
//
// Amounts sum the folio's own columns, the same way the printed Tax Invoice totals
// them: a routed Service Charge / GST line keeps its figure in serviceChargeAmount /
// taxAmount with amount 0, and a levy (postingType TAX — Green Tax) carries its figure
// in amount, outside the GST base. Every non-void line counts, whatever its date.
const gst: ReportDef = {
  key: "fin-gst",
  module: "FINANCIAL",
  name: "GST Report",
  description: "One line per invoice for the GST return, dated on departure: agent and TIN, stay dates, amount excluding tax, service charge, GST, Green Tax and total including tax.",
  insights: {
    kpis: [
      { label: "Invoices", agg: "count" },
      { label: "GST", agg: "sum", column: "gst", fromTotals: true, format: "currency" },
      { label: "Excl. tax", agg: "sum", column: "net", fromTotals: true, format: "currency" },
      { label: "Incl. tax", agg: "sum", column: "total", fromTotals: true, format: "currency" },
    ],
    visuals: [
      { type: "column", title: "Invoiced per day (incl. tax)", by: "invoiceDate", values: [{ label: "Invoiced", column: "total" }], format: "currency" },
      { type: "ranked", title: "By travel agent", by: "travelAgent", value: "total", format: "currency", top: 6 },
    ],
  },
  params: [{ key: "range", label: "Invoice date", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const folios = await prisma.folio.findMany({
      where: {
        propertyId,
        lineItems: { some: { isVoid: false } },
        OR: [
          { reservation: { status: "CHECKED_OUT", checkOutDate: { gte, lt } } },
          { reservationId: null, isClosed: true, closedBusinessDate: { gte, lt } },
        ],
      },
      select: {
        folioNumber: true, taxInvoiceNumber: true, closedBusinessDate: true, walkInGuestName: true,
        payeeProfile: guestSelect,
        lineItems: {
          where: { isVoid: false },
          select: { amount: true, taxAmount: true, serviceChargeAmount: true, chargeCode: { select: { code: true, postingType: true } } },
        },
        reservation: {
          select: {
            id: true, confirmationNo: true, checkInDate: true, checkOutDate: true,
            primaryGuest: guestSelect,
            travelAgent: { select: { firstName: true, lastName: true, companyName: true, profileType: true, tinNumber: true } },
          },
        },
      },
    });

    let unnumbered = 0;
    const rows = folios
      .map((f) => {
        let net = 0, sc = 0, gstAmt = 0, greenTax = 0;
        for (const li of f.lineItems) {
          if (isLevyLine(li.chargeCode)) greenTax += li.amount;
          else net += li.amount;
          sc += li.serviceChargeAmount || 0;
          gstAmt += li.taxAmount || 0;
        }
        const res = f.reservation;
        if (!f.taxInvoiceNumber) unnumbered++;
        const ta = res?.travelAgent ?? null;
        return {
          invoiceDate: res ? res.checkOutDate : f.closedBusinessDate!,
          // A folio whose tax invoice was never printed has no invoice number yet — shown
          // by its confirmation and folio number so it can still be found and printed.
          resId: res?.id ?? null,
          invoiceNo: f.taxInvoiceNumber ?? (res ? `${res.confirmationNo} / F${f.folioNumber}` : `Folio ${f.folioNumber}`),
          guest: res ? guestName(res.primaryGuest) : f.payeeProfile ? guestName(f.payeeProfile) : (f.walkInGuestName ?? "Walk-in"),
          travelAgent: ta ? guestName(ta) : "",
          tin: ta?.tinNumber ?? "",
          arrival: res?.checkInDate ?? null,
          departure: res?.checkOutDate ?? null,
          net: round2(net),
          serviceCharge: round2(sc),
          gst: round2(gstAmt),
          greenTax: round2(greenTax),
          total: round2(net + sc + gstAmt + greenTax),
          _numbered: !!f.taxInvoiceNumber,
        };
      })
      // Ordered on invoice date, then invoice number (INV-00012 is zero-padded, so it
      // sorts as text); a folio with no number yet sorts after the numbered ones that day.
      .sort(
        (a, b) =>
          a.invoiceDate.getTime() - b.invoiceDate.getTime() ||
          Number(b._numbered) - Number(a._numbered) ||
          a.invoiceNo.localeCompare(b.invoiceNo, undefined, { numeric: true })
      )
      .map(({ _numbered, ...r }) => r);

    const missingTin = rows.filter((r) => r.travelAgent && !r.tin).length;
    const gaps = [
      unnumbered && `${unnumbered} without a tax invoice no. (print the Tax Invoice)`,
      missingTin && `${missingTin} through an agent with no TIN (set it on the agent profile)`,
    ].filter(Boolean);
    const sum = (k: "net" | "serviceCharge" | "gst" | "greenTax" | "total") => round2(rows.reduce((s, r) => s + r[k], 0));
    return {
      title: "GST Report",
      subtitle: `Invoiced ${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))} — ${rows.length} invoice(s)`,
      note: gaps.length
        ? `Check before filing: ${gaps.join("; ")}.`
        : "Invoice date is the departure date (walk-in bills: the day the bill was closed).",
      columns: [
        { key: "invoiceDate", label: "Invoice Date", width: 0.9, format: "date" },
        { key: "invoiceNo", label: "Invoice No", width: 1, link: { to: "reservation", idKey: "resId" } },
        { key: "guest", label: "Guest Name", width: 1.4 },
        { key: "travelAgent", label: "Travel Agent", width: 1.3 },
        { key: "tin", label: "Agent TIN", width: 1 },
        { key: "arrival", label: "Arrival", width: 0.85, format: "date" },
        { key: "departure", label: "Departure", width: 0.85, format: "date" },
        { key: "net", label: "Excl Tax", width: 0.9, format: "currency" },
        { key: "serviceCharge", label: "Svc Charge", width: 0.9, format: "currency" },
        { key: "gst", label: "GST", width: 0.8, format: "currency" },
        { key: "greenTax", label: "Green Tax", width: 0.85, format: "currency" },
        { key: "total", label: "Incl Tax", width: 0.95, format: "currency" },
      ],
      rows,
      totals: {
        invoiceDate: "Total",
        net: sum("net"),
        serviceCharge: sum("serviceCharge"),
        gst: sum("gst"),
        greenTax: sum("greenTax"),
        total: sum("total"),
      },
    };
  },
};

// ─── Commission payable (Agent Portal plan A-19) ────────────────────────────
const commissionPayable: ReportDef = {
  key: "fin-commission",
  module: "FINANCIAL",
  name: "Commission",
  description: "Commission earned by travel agents and sources at check-out in the range: netted on their invoices, owed, or paid.",
  insights: {
    kpis: [
      { label: "Commission", agg: "sum", column: "amount" },
      { label: "Base", agg: "sum", column: "base" },
    ],
    visuals: [
      { type: "ranked", title: "By agent", by: "agent", value: "amount", format: "currency" },
      { type: "donut", title: "Status", by: "status", centerLabel: "lines" },
    ],
  },
  params: [{ key: "range", label: "Checked out between", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const rows = await prisma.agentCommission.findMany({ where: { propertyId, businessDate: { gte, lt } }, orderBy: { businessDate: "asc" } });
    const profiles = await prisma.profile.findMany({ where: { upid: { in: [...new Set(rows.map((r) => r.profileId))] } }, select: { upid: true, companyName: true, firstName: true } });
    const res = await prisma.reservation.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.reservationId))] } }, select: { id: true, confirmationNo: true } });
    const name = (id: string) => { const p = profiles.find((x) => x.upid === id); return p?.companyName || p?.firstName || ""; };
    return {
      title: "Commission",
      subtitle: `Checked out ${fmtDay(gte)} \u2013 ${fmtDay(new Date(lt.getTime() - 86_400_000))}`,
      columns: [
        { key: "date", label: "Date", width: 1, format: "date" },
        { key: "agent", label: "Agent / source", width: 1.6 },
        { key: "conf", label: "Booking", width: 1.1, link: { to: "reservation", idKey: "resId" } },
        { key: "mode", label: "Who pays", width: 1.1 },
        { key: "base", label: "Base", width: 0.9, format: "currency" },
        { key: "rate", label: "%", width: 0.5, format: "number" },
        { key: "amount", label: "Commission", width: 1, format: "currency" },
        { key: "status", label: "Status", width: 0.9 },
      ],
      rows: rows.map((r) => ({
        date: r.businessDate,
        agent: name(r.profileId),
        resId: r.reservationId,
        conf: res.find((x) => x.id === r.reservationId)?.confirmationNo ?? "",
        mode: r.mode === "AGENT_NET" ? "Agent, net" : r.mode === "AGENT_GROSS" ? "Agent, gross" : "Guest",
        base: r.baseAmount,
        rate: r.rate,
        amount: r.amount,
        status: r.status.charAt(0) + r.status.slice(1).toLowerCase(),
      })),
      totals: { base: round2(rows.reduce((s, r) => s + r.baseAmount, 0)), amount: round2(rows.reduce((s, r) => s + r.amount, 0)) },
    };
  },
};

// ─── Source production (Agent Portal plan §7 Reports) ───────────────────────
const sourceProduction: ReportDef = {
  key: "fin-source-production",
  module: "FINANCIAL",
  name: "Source Production",
  description: "Room nights, room revenue and commission per source and travel agent, for stays in the range.",
  insights: {
    kpis: [
      { label: "Room nights", agg: "sum", column: "nights" },
      { label: "Room revenue", agg: "sum", column: "revenue" },
    ],
    visuals: [{ type: "ranked", title: "Room revenue by source", by: "source", value: "revenue", format: "currency" }],
  },
  params: [{ key: "range", label: "Staying between", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const res = await prisma.reservation.findMany({
      where: { propertyId, checkInDate: { lt }, checkOutDate: { gt: gte }, status: { in: ["TENTATIVE", "RESERVED", "IN_HOUSE", "CHECKED_OUT"] }, OR: [{ sourceProfileId: { not: null } }, { travelAgentId: { not: null } }] },
      select: {
        id: true, status: true, checkInDate: true, checkOutDate: true, sourceProfileId: true, travelAgentId: true,
        sourceProfile: { select: { companyName: true, firstName: true } },
        travelAgent: { select: { companyName: true, firstName: true } },
        folios: { select: { lineItems: { where: { isVoid: false, roomAssignmentId: { not: null } }, select: { amount: true } } } },
      },
    });
    const commissions = await prisma.agentCommission.groupBy({ by: ["reservationId"], where: { reservationId: { in: res.map((r) => r.id) }, status: { not: "REVERSED" } }, _sum: { amount: true } });
    const by = new Map<string, { source: string; bookings: number; tentative: number; nights: number; revenue: number; commission: number }>();
    for (const r of res) {
      const p = r.sourceProfile ?? r.travelAgent;
      const key = r.sourceProfileId ?? r.travelAgentId ?? "";
      const row = by.get(key) ?? { source: p?.companyName || p?.firstName || "", bookings: 0, tentative: 0, nights: 0, revenue: 0, commission: 0 };
      row.bookings += 1;
      if (r.status === "TENTATIVE") row.tentative += 1;
      const from = Math.max(r.checkInDate.getTime(), gte.getTime());
      const to = Math.min(r.checkOutDate.getTime(), lt.getTime());
      row.nights += Math.max(0, Math.round((to - from) / 86_400_000));
      row.revenue = round2(row.revenue + r.folios.flatMap((f) => f.lineItems).reduce((s, l) => s + l.amount, 0));
      row.commission = round2(row.commission + (commissions.find((c) => c.reservationId === r.id)?._sum.amount ?? 0));
      by.set(key, row);
    }
    const rows = [...by.values()].sort((a, b) => b.revenue - a.revenue);
    return {
      title: "Source Production",
      subtitle: `Staying ${fmtDay(gte)} \u2013 ${fmtDay(new Date(lt.getTime() - 86_400_000))}`,
      columns: [
        { key: "source", label: "Source / agent", width: 1.8 },
        { key: "bookings", label: "Bookings", width: 0.8, format: "number" },
        { key: "tentative", label: "On option", width: 0.8, format: "number" },
        { key: "nights", label: "Room nights", width: 0.9, format: "number" },
        { key: "revenue", label: "Room revenue", width: 1.1, format: "currency" },
        { key: "commission", label: "Commission", width: 1, format: "currency" },
      ],
      rows,
      totals: {
        bookings: rows.reduce((s, r) => s + r.bookings, 0),
        nights: rows.reduce((s, r) => s + r.nights, 0),
        revenue: round2(rows.reduce((s, r) => s + r.revenue, 0)),
        commission: round2(rows.reduce((s, r) => s + r.commission, 0)),
      },
    };
  },
};

// ─── MIRA guest upload (CSV) ──────────────────────────────────────────────────
// MIRA takes Green Tax guest registrations as an API call or as an uploaded CSV in its
// "GuestUploadTemplate" layout (owner, 2026-12-21). This is the CSV: the same guests as the
// Green Tax Report, built by src/lib/mira/guest-record.ts (shared with the API) and written
// by src/lib/mira/csv.ts exactly as the template — Download as CSV gives the upload file.
const miraGuestUpload: ReportDef = {
  key: "fin-mira-guest-upload",
  module: "FINANCIAL",
  name: "MIRA Guest Upload",
  description: "Green Tax guest registrations in MIRA's upload layout — download as CSV to upload to MIRA.",
  insights: {
    kpis: [
      { label: "Guest records", agg: "count" },
      { label: "Incomplete", agg: "count", where: { column: "ready", equals: ["No"] }, tone: "danger" },
    ],
  },
  params: [{ key: "range", label: "Stayed between", type: "dateRange", required: true, defaultToday: true }],
  async run(rc): Promise<ReportResult> {
    const propertyId = await propertyOrThrow(rc);
    const range = rc.params.range as { from: Date; to: Date };
    const { gte, lt } = rangeBounds(range.from, range.to);
    const records = await miraGuestRecords(propertyId, { gte, lt });
    const incomplete = records.filter((r) => r.missing.length).length;
    return {
      title: "MIRA Guest Upload",
      subtitle: `Stayed ${fmtDay(gte)} – ${fmtDay(new Date(lt.getTime() - 86_400_000))} — ${records.length} guest(s)`,
      note:
        "Download as CSV for the file MIRA accepts." +
        (incomplete ? ` ${incomplete} guest(s) incomplete for MIRA — see the Issues column or the Missing Profile Information report.` : ""),
      columns: [
        { key: "registrationNo", label: "Guest Registration No.", width: 0.8, format: "number" },
        { key: "title", label: "Title", width: 0.4 },
        { key: "guestName", label: "Name of Guest", width: 1.8 },
        { key: "gender", label: "Gender", width: 0.5 },
        { key: "category", label: "Category", width: 0.5, format: "number", align: "center" },
        { key: "dateOfBirth", label: "Date of birth", width: 0.8, format: "date" },
        { key: "identificationNumber", label: "Identification No.", width: 1 },
        { key: "nationalityName", label: "Nationality", width: 1 },
        { key: "residenceName", label: "Country of Residence", width: 1 },
        { key: "bookingMethod", label: "Booking Method", width: 1 },
        { key: "checkInDate", label: "Check-in Date", width: 0.8, format: "date" },
        { key: "checkInTime", label: "Check-in Time", width: 0.5 },
        { key: "checkOutDate", label: "Check-out Date", width: 0.8, format: "date" },
        { key: "checkOutTime", label: "Check-out Time", width: 0.5 },
        { key: "roomNo", label: "Room No.", width: 0.5 },
        { key: "bookingReferenceNo", label: "Booking Reference No.", width: 0.9 },
        { key: "vip", label: "VIP Guest", width: 0.4 },
        { key: "issues", label: "Issues", width: 1.4 },
      ],
      rows: records.map((r) => ({
        ...r,
        vip: r.isVip ? "Yes" : "No",
        ready: r.missing.length ? "No" : "Yes",
        issues: r.missing.length ? `Missing ${r.missing.join(", ")}` : "",
      })),
    };
  },
  renderCsv: (result) => miraCsv(result.rows as unknown as MiraGuestRecord[]),
};

export const FINANCIAL_REPORTS: ReportDef[] = [journal, cashierSummary, outletSales, folioTax, greenTax, greenTaxMissing, miraGuestUpload, gst, commissionPayable, sourceProduction];
