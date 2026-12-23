import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { ForbiddenError, requirePermission, requireSession, type AuthContext } from "@/lib/scope";
import type { Action } from "@/lib/modules";

// Every channel-manager route is Osta's (owner, 2026-12-22; DECISIONS.md): Uppsolut runs all
// connections on its own account, and a hotel only sees whether it is connected
// (status.ts). These routes reach across enterprises ON PURPOSE, so the internal check in
// requireChannelAdmin() is the whole access control and must come first in every handler.
// The enterprise always comes from the connection or link acted on, never from the caller.

/** The Osta user, once they may do this to channel connections. */
export async function requireChannelAdmin(action: Action): Promise<AuthContext> {
  const ctx = await requireSession();
  if (!ctx.isInternal) throw new ForbiddenError("Only Osta staff can manage channel connections");
  requirePermission(ctx, "INTEGRATIONS", action);
  return ctx;
}

export async function findConnection(id: string) {
  const connection = await prisma.channelConnection.findUnique({ where: { id }, include: { property: { select: { name: true } } } });
  if (!connection) throw new ForbiddenError("Connection not found");
  return connection;
}

/** The property's link (its hotel id, mapping and sharing switch) with its connection. */
export async function findLink(id: string) {
  const link = await prisma.channelPropertyLink.findUnique({ where: { id }, include: { connection: true, property: { select: { name: true } } } });
  if (!link) throw new ForbiddenError("Link not found");
  return link;
}

/** ?connectionId= of a list route. */
export async function connectionParam(request: Request) {
  return findConnection(new URL(request.url).searchParams.get("connectionId") ?? "");
}

/** Written to the customer's own activity trail: it is their property being worked on. */
export async function logChannelActivity(
  ctx: AuthContext,
  entry: { enterpriseId: string; action: string; description: string; entityType: string; entityId: string }
): Promise<void> {
  const { enterpriseId, description, ...rest } = entry;
  await logActivity({ ctx, module: "INTEGRATIONS", ...rest, description: `${description} — by Osta platform admin`, targetEnterpriseId: enterpriseId });
}
