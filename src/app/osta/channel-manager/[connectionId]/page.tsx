import Link from "next/link"
import { notFound } from "next/navigation"
import { requireSession, hasPermission } from "@/lib/scope"
import { ConnectionActions } from "@/components/osta/channels/connection-actions"
import { ConnectionOverview } from "@/components/osta/channels/connection-overview"
import { ConnectionBadge } from "@/components/osta/channels/connection-shared"
import { InboundBookingsManager } from "@/components/osta/channels/inbound-bookings-manager"
import { MappingManager } from "@/components/osta/channels/mapping-manager"
import { SyncLogViewer } from "@/components/osta/channels/sync-log-viewer"
import { WorkspaceTabs } from "@/components/osta/workspace/workspace-lists"
import { PageHeader } from "@/components/ui/page-header"
import { listAllConnections } from "@/lib/channels/connection"

// One hotel's connection: its health, mapping, bookings and exchange log.
export default async function OstaChannelConnectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ connectionId: string }>
  searchParams: Promise<{ tab?: string }>
}) {
  const [{ connectionId }, sp, ctx] = await Promise.all([params, searchParams, requireSession()])
  const [connection] = ctx.isInternal && hasPermission(ctx, "INTEGRATIONS", "view") ? await listAllConnections(connectionId) : []
  if (!connection) notFound()

  const { property, enterprise, linkId, retired } = connection
  const canManage = hasPermission(ctx, "INTEGRATIONS", "update")
  // Nothing can be mapped for a channel manager that was removed.
  const tabs = [
    { key: "overview", label: "Overview" },
    ...(linkId && !retired ? [{ key: "mapping", label: "Mapping" }] : []),
    { key: "bookings", label: "Bookings", count: connection.bookingsToResolve || undefined, alert: true },
    { key: "logs", label: "Exchange log" },
  ]
  const tab = tabs.find((t) => t.key === sp.tab)?.key ?? "overview"

  return (
    <div className="space-y-6">
      <PageHeader
        title={property.name}
        tabTitle={`${property.name} · Channel Manager · Osta`}
        crumb={property.name}
        align="end"
        description={
          <span className="flex flex-wrap items-center gap-2">
            <ConnectionBadge connection={connection} />
            <Link href={`/osta/enterprises/${enterprise.id}`} className="hover:underline">{enterprise.name}</Link>
          </span>
        }
        actions={<ConnectionActions connection={connection} canManage={canManage} canDelete={hasPermission(ctx, "INTEGRATIONS", "delete")} />}
      />
      <div className="border-b">
        <WorkspaceTabs label="Connection sections" base={`/osta/channel-manager/${connection.id}`} current={tab} tabs={tabs} />
      </div>
      {tab === "overview" && <ConnectionOverview connection={connection} canManage={canManage} />}
      {tab === "mapping" && linkId && <MappingManager linkId={linkId} canManage={canManage} />}
      {tab === "bookings" && <InboundBookingsManager connectionId={connection.id} canManage={canManage} />}
      {tab === "logs" && <SyncLogViewer connectionId={connection.id} />}
    </div>
  )
}
