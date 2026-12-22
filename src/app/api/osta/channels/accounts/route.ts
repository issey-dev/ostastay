import { NextResponse } from "next/server";
import { ForbiddenError, requirePermission, requireSession } from "@/lib/scope";
import { logActivity } from "@/lib/activity-log";
import { listAccounts, saveAccountKey, saveAccountWebhookSecret } from "@/lib/channels/accounts";
import { makeLogSink } from "@/lib/channels/connection";
import { channelErrorResponse } from "@/lib/channels/http";
import { getProviderInfo, readSetupInput } from "@/lib/channels/providers/info";

// Uppsolut's own account at each channel manager that customers do not hold a key for. Osta staff
// only. The key and the webhook secret are write-only: nothing here ever returns them.

async function requireOsta(action: "view" | "update") {
  const ctx = await requireSession();
  if (!ctx.isInternal) throw new ForbiddenError("Only Osta staff can manage Uppsolut's channel-manager accounts");
  requirePermission(ctx, "INTEGRATIONS", action);
  return ctx;
}

export async function GET() {
  try {
    await requireOsta("view");
    return NextResponse.json({ accounts: await listAccounts() });
  } catch (error) {
    return channelErrorResponse(error);
  }
}

/** { provider, webhookSecret } or { provider, ...the vendor's setup fields }. */
export async function PATCH(request: Request) {
  try {
    const ctx = await requireOsta("update");
    const body = await request.json().catch(() => null);
    const provider = typeof body?.provider === "string" ? body.provider : "";
    const { displayName } = getProviderInfo(provider);

    const secret = typeof body?.webhookSecret === "string" ? body.webhookSecret.trim() : null;
    if (secret !== null) {
      await saveAccountWebhookSecret(provider, secret);
    } else {
      const input = readSetupInput(provider, body);
      if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400 });
      await saveAccountKey(provider, input.setup, makeLogSink({ enterpriseId: ctx.enterpriseId, connectionName: `${displayName} account` }));
    }

    await logActivity({
      ctx,
      module: "INTEGRATIONS",
      action: "UPDATE",
      description: `Saved the ${secret !== null ? "webhook signing secret" : "key"} of Uppsolut's ${displayName} account`,
      entityType: "ChannelProviderAccount",
    });
    return NextResponse.json({ accounts: await listAccounts() });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
