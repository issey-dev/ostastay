import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decryptSecret } from "@/lib/secret-crypto";
import { miraGuestRecords } from "@/lib/mira/guest-record";
import { zonedInstant } from "@/lib/green-tax-sheet";
import {
  MGIS_BATCH_SIZE,
  MgisError,
  cancelGuest,
  isGuestRefusal,
  registerGuest,
  toGuestRequest,
  type MgisConnection,
  type MgisGuestRequest,
} from "@/lib/mira/api";

// Sending guest registrations to MIRA's MGIS API (DEV_LOG.md "MIRA guest registration"; DECISIONS "MIRA guest
// registration"). Safe to run repeatedly — the job runs it on every cron tick and "Send now"
// runs it on demand:
//
// - A registration is sent when it is new, or when what MIRA would get has changed since the
//   last send (check-out, a corrected profile, a renumbering). MIRA matches it on externalId
//   and miraId, so a resend updates the same record.
// - One that lacks what MIRA needs is not sent; it is marked INCOMPLETE with the list.
// - MIRA cannot edit a guest's name or ID number. When either changes after a send, the old
//   record is cancelled and the guest is registered again under a new External Id (id~2…).
// - A cancellation (that, or a registration removed in the Hub) is queued in
//   MiraCancellation and retried until MIRA takes it.
// - MIRA keeps each Reg No for one active guest, and refuses a check-in in the future (tested on
//   UAT, 2026-12-22). So cancellations go first (freeing numbers), guests go in Reg No order
//   (a renumbering moves numbers down), and a check-in still ahead waits for a later run.
// - One guest per call: on UAT the bulk endpoint dropped the date of birth and ignored
//   cancelRegistration (src/lib/mira/api.ts).

export const MIRA_STATUS = { SENT: "SENT", FAILED: "FAILED", INCOMPLETE: "INCOMPLETE" } as const;

/** Sent registrations are re-checked for changes while the stay ended this recently. */
const RECHECK_DAYS = 30;
/** Most registrations looked at in one run; the next run picks up the rest. */
const MAX_PER_RUN = 1000;
/** A cancellation MIRA keeps refusing stops being retried after this many attempts. */
export const MAX_CANCEL_ATTEMPTS = 20;

export type MiraSyncResult = { sent: number; failed: number; incomplete: number; cancelled: number; unchanged: number; summary: string };

/** The connection, with its key decrypted — null when the property has no key saved. */
export async function miraConnectionFor(propertyId: string) {
  const c = await prisma.miraConnection.findUnique({ where: { propertyId } });
  const apiKey = c ? decryptSecret(c.apiKey) : null;
  if (!c || !apiKey) return null;
  return { row: c, conn: { baseUrl: c.baseUrl, apiKey } satisfies MgisConnection };
}

/** The External Id after `current` for a re-entry: id, id~2, id~3… */
export function nextExternalId(id: string, current: string | null): string {
  const m = current ? /~(\d+)$/.exec(current) : null;
  return `${id}~${m ? Number(m[1]) + 1 : 2}`;
}

/** Whether MIRA's record must be replaced rather than updated (name or ID number changed). */
export function needsReentry(prev: MgisGuestRequest | null, next: MgisGuestRequest): boolean {
  if (!prev) return false;
  const norm = (s: string | null) => (s ?? "").trim().toUpperCase();
  return norm(prev.guestName) !== norm(next.guestName) || norm(prev.identificationNumber) !== norm(next.identificationNumber);
}

/**
 * The payload without the ids, for "has anything changed?". Keys sorted: the stored copy
 * comes back from a jsonb column, which does not keep key order.
 */
export function payloadKey(p: MgisGuestRequest): string {
  const { miraId: _m, externalId: _e, ...rest } = p;
  void _m;
  void _e;
  return JSON.stringify(Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))));
}

/** Queue MIRA's record of a registration being deleted (call inside the delete's transaction). */
export async function queueMiraCancellation(
  tx: Prisma.TransactionClient,
  reg: { propertyId: string; miraId: string | null; miraExternalId: string | null; miraPayload: Prisma.JsonValue | null },
) {
  if (!reg.miraPayload || !reg.miraExternalId) return;
  await tx.miraCancellation.create({
    data: { propertyId: reg.propertyId, miraId: reg.miraId, externalId: reg.miraExternalId, payload: reg.miraPayload as Prisma.InputJsonValue },
  });
}

/** The error text to keep: MIRA's reason alone for a refused guest, the whole message otherwise. */
const refusalText = (e: unknown) =>
  (e instanceof MgisError ? (isGuestRefusal(e) ? e.message.replace(/^MIRA answered \d+: /, "") : e.message) : "Sending to MIRA failed.").slice(0, 500);

/** Send queued cancellations, oldest first. Stops (and returns unreachable) if MIRA can't be reached. */
async function sendCancellations(propertyId: string, conn: MgisConnection, fetchImpl?: typeof fetch) {
  const queue = await prisma.miraCancellation.findMany({
    where: { propertyId, doneAt: null, attempts: { lt: MAX_CANCEL_ATTEMPTS } },
    orderBy: { createdAt: "asc" },
    take: MGIS_BATCH_SIZE,
  });
  let done = 0;
  let failed = 0;
  for (const q of queue) {
    const guest = { ...(q.payload as unknown as MgisGuestRequest), miraId: q.miraId, externalId: q.externalId };
    try {
      await cancelGuest(conn, guest, fetchImpl);
      done++;
      await prisma.miraCancellation.update({ where: { id: q.id }, data: { doneAt: new Date(), attempts: { increment: 1 }, lastError: null } });
    } catch (e) {
      failed++;
      await prisma.miraCancellation.update({ where: { id: q.id }, data: { attempts: { increment: 1 }, lastError: refusalText(e) } });
      if (!isGuestRefusal(e)) return { done, failed, unreachable: e };
    }
  }
  return { done, failed, unreachable: null as unknown };
}

/**
 * Send this property's new and changed registrations to MIRA, and its queued cancellations.
 * Throws only when the property has no connection; MIRA's own answers are recorded per
 * registration and in the summary.
 */
export async function syncMiraProperty(propertyId: string, opts: { now?: Date; fetchImpl?: typeof fetch } = {}): Promise<MiraSyncResult> {
  const now = opts.now ?? new Date();
  const found = await miraConnectionFor(propertyId);
  if (!found) throw new MgisError("Save the MIRA API key first.", null);
  const { row, conn } = found;
  const { timeZone } = await prisma.property.findUniqueOrThrow({ where: { id: propertyId }, select: { timeZone: true } });

  const sendFrom = row.sendFrom ?? new Date(Date.UTC(row.createdAt.getUTCFullYear(), row.createdAt.getUTCMonth(), row.createdAt.getUTCDate()));
  const recheckFrom = new Date(Math.max(sendFrom.getTime(), now.getTime() - RECHECK_DAYS * 86_400_000));
  const candidates = await prisma.guestRegistration.findMany({
    where: {
      propertyId,
      OR: [
        { miraStatus: { not: MIRA_STATUS.SENT }, reservation: { checkOutDate: { gte: sendFrom } } },
        { miraStatus: null, reservation: { checkOutDate: { gte: sendFrom } } },
        { miraStatus: MIRA_STATUS.SENT, reservation: { checkOutDate: { gte: recheckFrom } } },
      ],
    },
    select: { id: true, year: true, miraId: true, miraExternalId: true, miraStatus: true, miraPayload: true, miraError: true },
    orderBy: { businessDate: "asc" },
    take: MAX_PER_RUN,
  });
  const regById = new Map(candidates.map((c) => [c.id, c]));
  const records = candidates.length ? await miraGuestRecords(propertyId, { ids: candidates.map((c) => c.id) }) : [];

  let incomplete = 0;
  let unchanged = 0;
  let waiting = 0;
  const toSend: { regId: string; year: number; payload: MgisGuestRequest }[] = [];

  for (const rec of records) {
    const reg = regById.get(rec.externalId)!;
    if (rec.missing.length) {
      incomplete++;
      const error = `Missing: ${rec.missing.join(", ")}`;
      if (reg.miraStatus !== MIRA_STATUS.INCOMPLETE || reg.miraError !== error) {
        await prisma.guestRegistration.update({ where: { id: reg.id }, data: { miraStatus: MIRA_STATUS.INCOMPLETE, miraError: error } });
      }
      continue;
    }
    // MIRA refuses a check-in that hasn't happened yet; a later run sends it.
    if (zonedInstant(rec.checkInDate, rec.checkInTime, timeZone).getTime() > now.getTime()) {
      waiting++;
      continue;
    }
    const prev = (reg.miraPayload as unknown as MgisGuestRequest | null) ?? null;
    let externalId = reg.miraExternalId ?? reg.id;
    let miraId = reg.miraId;
    let payload = toGuestRequest(rec, { externalId, miraId });

    if (reg.miraStatus === MIRA_STATUS.SENT && prev && payloadKey(prev) === payloadKey(payload)) {
      unchanged++;
      continue;
    }
    if (prev && reg.miraId && needsReentry(prev, payload)) {
      // MIRA can't edit these: cancel the old record (sent below, before any registration, which
      // frees its Reg No) and register the guest afresh.
      await prisma.$transaction(async (tx) => {
        await queueMiraCancellation(tx, { propertyId, miraId: reg.miraId, miraExternalId: externalId, miraPayload: reg.miraPayload });
        externalId = nextExternalId(reg.id, externalId);
        miraId = null;
        await tx.guestRegistration.update({ where: { id: reg.id }, data: { miraId: null, miraExternalId: externalId, miraPayload: Prisma.DbNull } });
      });
      payload = toGuestRequest(rec, { externalId, miraId });
    }
    toSend.push({ regId: reg.id, year: reg.year, payload });
  }

  const cancels = await sendCancellations(propertyId, conn, opts.fetchImpl);

  let sent = 0;
  let failed = 0;
  let stopped: string | null = cancels.unreachable ? refusalText(cancels.unreachable) : null;
  // Reg No order: after a renumbering each guest moves into a number the previous one just left.
  toSend.sort((a, b) => a.year - b.year || (a.payload.guestRegistrationNo ?? 0) - (b.payload.guestRegistrationNo ?? 0));
  for (const b of stopped ? [] : toSend.slice(0, MGIS_BATCH_SIZE)) {
    try {
      const res = await registerGuest(conn, b.payload, opts.fetchImpl);
      sent++;
      const miraId = res?.miraId || b.payload.miraId;
      await prisma.guestRegistration.update({
        where: { id: b.regId },
        data: {
          miraStatus: MIRA_STATUS.SENT,
          miraId,
          miraExternalId: b.payload.externalId,
          miraPayload: { ...b.payload, miraId } as unknown as Prisma.InputJsonValue,
          miraSentAt: new Date(),
          miraError: null,
        },
      });
    } catch (e) {
      failed++;
      await prisma.guestRegistration.update({
        where: { id: b.regId },
        data: { miraStatus: MIRA_STATUS.FAILED, miraExternalId: b.payload.externalId, miraError: refusalText(e) },
      });
      // MIRA down or the key refused: stop, the next run retries.
      if (!isGuestRefusal(e)) {
        stopped = refusalText(e);
        break;
      }
    }
  }
  const later = Math.max(0, toSend.length - sent - failed);

  const parts = [
    `${sent} sent`,
    failed && `${failed} failed`,
    incomplete && `${incomplete} incomplete`,
    waiting && `${waiting} not checked in yet`,
    later && `${later} for the next run`,
    cancels.done && `${cancels.done} cancelled`,
    cancels.failed && `${cancels.failed} cancellation${cancels.failed === 1 ? "" : "s"} failed`,
    stopped && `stopped: ${stopped}`,
  ].filter(Boolean);
  const summary = parts.join(", ");
  await prisma.miraConnection.update({ where: { propertyId }, data: { lastSyncAt: new Date(), lastSyncSummary: summary.slice(0, 500) } });
  return { sent, failed, incomplete, cancelled: cancels.done, unchanged, summary };
}
