"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeftRight, Plus } from "@/components/icons"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ListTable, type ListColumn } from "@/components/ui/list-table"
import { DesktopOnlyNotice } from "@/components/ui/mobile"
import { MobileCard, MobileCardList } from "@/components/ui/mobile-card"
import { PageHeader } from "@/components/ui/page-header"
import { ChannelAccountsCard } from "@/components/osta/channels/accounts-card"
import { ChannelConnectDialog, type PropertyOption } from "@/components/osta/channels/connect-dialog"
import { type Connection, ConnectionBadge, formatDateTime } from "@/components/osta/channels/connection-shared"
import { getProviderInfo } from "@/lib/channels/providers/info"

// Every hotel Uppsolut runs through a channel manager. One row each; opening a row is where that
// hotel is mapped, checked and troubleshot ([connectionId]/page.tsx).

export function ConnectionsList({ canConnect, canManage }: { canConnect: boolean; canManage: boolean }) {
  const router = useRouter()
  const [connections, setConnections] = useState<Connection[]>([])
  const [properties, setProperties] = useState<PropertyOption[]>([])
  const [channelAddons, setChannelAddons] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      const [connRes, propRes] = await Promise.all([fetch("/api/osta/channels/connections"), fetch("/api/osta/properties?status=ACTIVE")])
      if (!connRes.ok || !propRes.ok) throw new Error("failed")
      const [data, props] = await Promise.all([connRes.json(), propRes.json()])
      setConnections(data.connections ?? [])
      setChannelAddons(data.channelAddons ?? [])
      setProperties(
        (Array.isArray(props) ? props : (props.properties ?? []))
          .filter((p: { enterprise?: { id: string } }) => p.enterprise)
          .map((p: { id: string; name: string; code: string; enterprise: { id: string; name: string } }) => ({
            id: p.id,
            name: p.name,
            code: p.code,
            enterpriseId: p.enterprise.id,
            enterpriseName: p.enterprise.name,
          }))
      )
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Credits are counted per ACCOUNT at the channel manager, so the latest reading by any of its
  // connections is the account's.
  const pools = useMemo(() => {
    const latest = new Map<string, Connection>()
    for (const c of connections) {
      if (c.rateLimitObservedAt === null || c.rateLimitTotal === null) continue
      const seen = latest.get(c.provider)
      if (!seen || c.rateLimitObservedAt > seen.rateLimitObservedAt!) latest.set(c.provider, c)
    }
    return [...latest.values()]
  }, [connections])

  const connected = useMemo(() => new Set(connections.map((c) => c.property.id)), [connections])

  const columns: ListColumn<Connection>[] = [
    {
      key: "property",
      header: "Hotel",
      primary: true,
      className: "min-w-40",
      sortValue: (c) => c.property.name,
      cell: (c) => (
        <span className="flex flex-col">
          {c.property.name}
          <span className="text-xs font-normal text-muted-foreground">{c.enterprise.name}</span>
        </span>
      ),
    },
    {
      key: "provider",
      header: "Channel manager",
      sortValue: (c) => getProviderInfo(c.provider).displayName,
      cell: (c) => (
        <span className="flex flex-col">
          {getProviderInfo(c.provider).displayName}
          <span className="text-xs text-muted-foreground">Hotel {c.externalPropertyId ?? "—"}</span>
        </span>
      ),
    },
    { key: "status", header: "Status", sortValue: (c) => (c.retired ? "RETIRED" : c.status), cell: (c) => <ConnectionBadge connection={c} /> },
    { key: "sharing", header: "Sharing", sortValue: (c) => (c.syncEnabled ? 1 : 0), cell: (c) => <Sharing c={c} /> },
    {
      key: "bookings",
      header: "To resolve",
      align: "right",
      sortValue: (c) => c.bookingsToResolve,
      cell: (c) => <ToResolve c={c} />,
    },
    { key: "checked", header: "Last checked", className: "max-xl:hidden", headClassName: "max-xl:hidden", sortValue: (c) => c.lastHealthCheckAt ?? "", cell: (c) => formatDateTime(c.lastHealthCheckAt) },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Channel Manager"
        tabTitle="Channel Manager · Osta"
        hint="Every hotel that sells through a channel manager, on Uppsolut's own account. Open a hotel to map its rooms and rates, turn sharing on, and see its bookings and exchange log. Hotels only see whether they are connected."
        actions={
          canConnect && (
            <Button onClick={() => setConnectOpen(true)} disabled={loading || failed}>
              <Plus className="h-4 w-4 mr-2" />
              Connect a hotel
            </Button>
          )
        }
      />
      <DesktopOnlyNotice feature="Channel Manager administration" description="You can still read everything below. To make changes comfortably, open the console on a tablet or computer." />
      <ChannelAccountsCard canManage={canManage} />

      {pools.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Shared API credits</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {pools.map((pool) => (
              <p key={pool.provider} className="text-sm">
                <span className="text-2xl font-bold">
                  {pool.rateLimitRemaining} / {pool.rateLimitTotal}
                </span>{" "}
                <span className="text-muted-foreground">
                  {getProviderInfo(pool.provider).displayName} credits left at {formatDateTime(pool.rateLimitObservedAt)}. Every hotel on the
                  account shares them; a pause limit on a hotel keeps it from using them all.
                </span>
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      <ListTable
        rows={connections}
        columns={columns}
        rowKey={(c) => c.id}
        rowHref={(c) => `/osta/channel-manager/${c.id}`}
        loading={loading}
        error={failed}
        onRetry={() => void load()}
        empty={{
          icon: ArrowLeftRight,
          title: "No hotel is connected yet",
          description: "Add the hotel in the channel manager's partner portal, then connect it here.",
        }}
        mobile={
          <MobileCardList>
            {connections.map((c) => (
              <MobileCard
                key={c.id}
                title={c.property.name}
                subtitle={c.enterprise.name}
                badge={<ConnectionBadge connection={c} />}
                tone={c.retired || c.status === "ERROR" ? "danger" : undefined}
                onClick={() => router.push(`/osta/channel-manager/${c.id}`)}
                meta={[
                  { label: "Channel manager", value: getProviderInfo(c.provider).displayName },
                  { label: "Sharing", value: <Sharing c={c} /> },
                  { label: "Bookings to resolve", value: <ToResolve c={c} /> },
                ]}
              />
            ))}
          </MobileCardList>
        }
      />

      <ChannelConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        properties={properties.filter((p) => !connected.has(p.id))}
        channelAddons={channelAddons}
        onConnected={(id) => router.push(`/osta/channel-manager/${id}?tab=mapping`)}
      />
    </div>
  )
}

function Sharing({ c }: { c: Connection }) {
  if (c.retired) return <span className="text-muted-foreground">—</span>
  if (c.blockedByLicence) return <Badge variant="destructive">Add-on is off</Badge>
  return c.syncEnabled ? "On" : <span className="text-muted-foreground">Off</span>
}

function ToResolve({ c }: { c: Connection }) {
  return c.bookingsToResolve > 0 ? <Badge variant="destructive">{c.bookingsToResolve}</Badge> : <span className="text-muted-foreground">0</span>
}
