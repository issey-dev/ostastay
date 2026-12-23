import { requireSession, hasPermission } from "@/lib/scope"
import { ConnectionsList } from "@/components/osta/channels/connections-list"

// Every hotel's channel-manager connection. Uppsolut runs them all on its own account, so
// everything is set up and looked after here (DECISIONS.md, 2026-12-22). The Osta layout already
// bounced anyone who isn't internal, and the API routes check again.
export default async function OstaChannelManagerPage() {
  const ctx = await requireSession()
  return <ConnectionsList canConnect={hasPermission(ctx, "INTEGRATIONS", "create")} canManage={hasPermission(ctx, "INTEGRATIONS", "update")} />
}
