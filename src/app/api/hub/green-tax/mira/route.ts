import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { MGIS_UAT_URL, normaliseBaseUrl } from "@/lib/mira/api";
import { MAX_CANCEL_ATTEMPTS, MIRA_STATUS } from "@/lib/mira/sync";
import { sheetGuestName } from "@/lib/green-tax-sheet";
import { greenTaxContext, greenTaxError } from "../_shared";

// The property's MIRA (MGIS) connection — Hub > the property > Green Tax. GREEN_TAX
// permission, like the register. The API key is write-only: it is stored encrypted and only
// its last four characters ever come back.

function keyHint(stored: string | null): string | null {
  try {
    const key = decryptSecret(stored);
    return key ? key.slice(-4) : null;
  } catch {
    return "????";
  }
}

/** GET /api/hub/green-tax/mira?propertyId=… — connection settings and send status. */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const { propertyId } = await greenTaxContext("view", url.searchParams.get("propertyId"));
    const [conn, counts, issues, cancels] = await Promise.all([
      prisma.miraConnection.findUnique({ where: { propertyId } }),
      prisma.guestRegistration.groupBy({ by: ["miraStatus"], where: { propertyId, miraStatus: { not: null } }, _count: true }),
      prisma.guestRegistration.findMany({
        where: { propertyId, miraStatus: { in: [MIRA_STATUS.FAILED, MIRA_STATUS.INCOMPLETE] } },
        select: {
          id: true, registrationNo: true, year: true, miraStatus: true, miraError: true, miraSentAt: true,
          profile: { select: { firstName: true, middleName: true, lastName: true } },
          reservation: { select: { id: true, confirmationNo: true } },
        },
        orderBy: [{ year: "desc" }, { registrationNo: "desc" }],
        take: 100,
      }),
      prisma.miraCancellation.findMany({
        where: { propertyId, doneAt: null },
        select: { id: true, externalId: true, attempts: true, lastError: true, createdAt: true, payload: true },
        orderBy: { createdAt: "asc" },
        take: 50,
      }),
    ]);
    const count = (s: string) => counts.find((c) => c.miraStatus === s)?._count ?? 0;
    return NextResponse.json(
      {
        connection: {
          baseUrl: conn?.baseUrl ?? MGIS_UAT_URL,
          keyHint: keyHint(conn?.apiKey ?? null),
          autoSend: conn?.autoSend ?? false,
          sendFrom: conn?.sendFrom?.toISOString().slice(0, 10) ?? null,
          lastTestAt: conn?.lastTestAt ?? null,
          lastTestOk: conn?.lastTestOk ?? null,
          lastTestMessage: conn?.lastTestMessage ?? null,
          lastSyncAt: conn?.lastSyncAt ?? null,
          lastSyncSummary: conn?.lastSyncSummary ?? null,
        },
        counts: { sent: count(MIRA_STATUS.SENT), failed: count(MIRA_STATUS.FAILED), incomplete: count(MIRA_STATUS.INCOMPLETE) },
        issues: issues.map((r) => ({
          id: r.id,
          registrationNo: r.registrationNo,
          year: r.year,
          status: r.miraStatus,
          error: r.miraError,
          guestName: sheetGuestName(r.profile),
          reservationId: r.reservation.id,
          confirmationNo: r.reservation.confirmationNo,
        })),
        cancellations: cancels.map((c) => ({
          id: c.id,
          externalId: c.externalId,
          guestName: (c.payload as { guestName?: string } | null)?.guestName ?? null,
          attempts: c.attempts,
          stopped: c.attempts >= MAX_CANCEL_ATTEMPTS,
          lastError: c.lastError,
          createdAt: c.createdAt,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return greenTaxError(error);
  }
}

const schema = z.object({
  propertyId: z.string(),
  baseUrl: z.string().trim().min(1).max(200),
  /** A new key; omitted or empty keeps the saved one. */
  apiKey: z.string().trim().max(500).optional(),
  clearKey: z.boolean().optional(),
  autoSend: z.boolean(),
  sendFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

/** PUT /api/hub/green-tax/mira — save the connection. */
export async function PUT(request: Request) {
  try {
    const body = schema.parse(await request.json());
    const { ctx, propertyId, propertyName } = await greenTaxContext("update", body.propertyId);
    const baseUrl = normaliseBaseUrl(body.baseUrl);
    if (!baseUrl) return NextResponse.json({ error: "Enter MIRA's https address, for example " + MGIS_UAT_URL }, { status: 400 });

    const existing = await prisma.miraConnection.findUnique({ where: { propertyId }, select: { apiKey: true, baseUrl: true } });
    const apiKey = body.clearKey ? null : body.apiKey ? encryptSecret(body.apiKey) : (existing?.apiKey ?? null);
    if (body.autoSend && !apiKey) return NextResponse.json({ error: "Save the MIRA API key before turning on automatic sending." }, { status: 400 });
    const keyChanged = body.clearKey || !!body.apiKey || baseUrl !== existing?.baseUrl;

    const data = {
      baseUrl,
      apiKey,
      autoSend: body.autoSend,
      sendFrom: body.sendFrom ? new Date(`${body.sendFrom}T00:00:00Z`) : null,
      // A new key or address has not been tested.
      ...(keyChanged ? { lastTestAt: null, lastTestOk: null, lastTestMessage: null } : {}),
    };
    await prisma.miraConnection.upsert({ where: { propertyId }, create: { propertyId, ...data }, update: data });
    await logActivity({
      ctx, module: "GREEN_TAX", action: "UPDATE", entityType: "MiraConnection", entityId: propertyId,
      description: `Updated the MIRA connection at ${propertyName}: ${baseUrl}, automatic sending ${body.autoSend ? "on" : "off"}` +
        (body.clearKey ? ", API key removed" : body.apiKey ? ", new API key saved" : ""),
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return greenTaxError(error);
  }
}
