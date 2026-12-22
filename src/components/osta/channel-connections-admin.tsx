"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { ArrowLeftRight, RefreshCw, Trash2, Plus, KeyRound, ClipboardList, Building2 } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { StatusBadge } from "@/components/ui/status-badge"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { SearchableSelect } from "@/components/ui/searchable-select"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/ui/error-state"
import { useConfirm } from "@/components/providers/confirm-provider"
import { toast } from "@/lib/toast"
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info"
import {
  type Connection,
  ConnectionBadge,
  RateLimitPanel,
  PollWindowRow,
  formatDateTime,
} from "@/components/hub/connection-shared"

// The Osta console's cross-tenant channel-manager screen, for the master-account topology
// (.agents/docs/DECISIONS.md, 2026-08-02): one Beds24 account owned by the app owner, all
// connections draining a single shared API credit pool. ONE CONNECTION PER PROPERTY since
// 2026-09-23 (HUB_SETUP_PLAN.md, Phase 4): a customer requests each property's connection
// and Uppsolut makes it here — invite code → property, with that property's Beds24
// property id linked in the same step. Also here: health checks / keep-alives, webhook URL
// generation (the admin is the one pasting them into Beds24 anyway), self-throttle floors,
// re-authorizing and removal. Room-type and rate MAPPING is deliberately absent — that is
// the property's own, in its Hub area.
//
// Since 2026-10-14 an enterprise may connect its OWN Beds24 account from its Hub. Those
// connections are theirs (owner, 2026-11-07): the API sends only whether each one is
// running, and this screen lists them read-only, apart from the ones Uppsolut runs.

type PlatformConnection = Connection & {
  managedBy: "OSTA"
  enterprise: { id: string; name: string; slug: string }
  property: { id: string; name: string; code: string }
  externalPropertyId: string | null
}

/** An enterprise-run connection: whether it is running, nothing else. */
type EnterpriseConnection = {
  id: string
  managedBy: "ENTERPRISE"
  provider: string
  name: string
  running: boolean
  enterprise: { id: string; name: string; slug: string }
  property: { id: string; name: string; code: string }
}

type PropertyOption = { id: string; name: string; code: string; enterpriseName: string }

// Sent explicitly with the connect form; the picker comes with the second channel manager
// (CHANNEL_PROVIDERS_PLAN.md, Phase 5).
const CONNECT_TO = ACTIVE_PROVIDER_INFO[0]
const MASTER_ACCOUNT = `the master ${CONNECT_TO.displayName} account`

const connectSchema = z.object({
  propertyId: z.string().min(1, "Pick the customer property"),
  externalPropertyId: z.string().trim().min(1, `Enter the property's id in ${CONNECT_TO.displayName}`),
  name: z.string().trim().min(1, "Give this connection a name").max(60, "Keep the name under 60 characters"),
  inviteCode: z.string().trim().min(1, `Paste the invite code from ${MASTER_ACCOUNT}`),
})
type ConnectFormValues = z.infer<typeof connectSchema>

const reauthSchema = z.object({
  inviteCode: z.string().trim().min(1, "Paste the new invite code"),
})
type ReauthFormValues = z.infer<typeof reauthSchema>

export function ChannelConnectionsAdmin({ canManage }: { canManage: boolean }) {
  const confirm = useConfirm()
  const [connections, setConnections] = useState<PlatformConnection[]>([])
  const [enterpriseConnections, setEnterpriseConnections] = useState<EnterpriseConnection[]>([])
  const [properties, setProperties] = useState<PropertyOption[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [reauthFor, setReauthFor] = useState<PlatformConnection | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // The one moment a webhook URL exists in plaintext — held only until the dialog closes.
  const [mintedWebhook, setMintedWebhook] = useState<{ connectionName: string; url: string; provider: string } | null>(null)
  const [resyncFor, setResyncFor] = useState<PlatformConnection | null>(null)
  const [resyncHours, setResyncHours] = useState("168")
  const [resyncBusy, setResyncBusy] = useState(false)
  const [resyncResult, setResyncResult] = useState<string | null>(null)

  const connectForm = useForm<ConnectFormValues>({
    resolver: zodResolver(connectSchema),
    mode: "onChange",
    defaultValues: { propertyId: "", externalPropertyId: "", name: "", inviteCode: "" },
  })
  const reauthForm = useForm<ReauthFormValues>({
    resolver: zodResolver(reauthSchema),
    mode: "onChange",
    defaultValues: { inviteCode: "" },
  })

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const [connRes, entRes] = await Promise.all([
        fetch("/api/osta/channels/connections"),
        fetch("/api/osta/properties?status=ACTIVE"),
      ])
      if (!connRes.ok || !entRes.ok) throw new Error("failed")
      const connData = await connRes.json()
      const entData = await entRes.json()
      const all: (PlatformConnection | EnterpriseConnection)[] = connData.connections ?? []
      setConnections(all.filter((c): c is PlatformConnection => c.managedBy === "OSTA"))
      setEnterpriseConnections(all.filter((c): c is EnterpriseConnection => c.managedBy === "ENTERPRISE"))
      // Every customer property, across enterprises — the connect form offers the ones not
      // yet connected.
      setProperties(
        (Array.isArray(entData) ? entData : entData.properties ?? [])
          .filter((p: { enterprise?: { slug: string } }) => p.enterprise)
          .map((p: { id: string; name: string; code: string; enterprise: { name: string } }) => ({
            id: p.id,
            name: p.name,
            code: p.code,
            enterpriseName: p.enterprise.name,
          }))
      )
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // The shared pool is per Beds24 ACCOUNT, so with one master account the most recently
  // observed reading — whichever connection happened to see it — IS the pool's state.
  const latestPool = useMemo(() => {
    const observed = connections.filter((c) => c.rateLimitObservedAt !== null && c.rateLimitTotal !== null)
    if (observed.length === 0) return null
    return observed.reduce((a, b) =>
      new Date(a.rateLimitObservedAt!).getTime() >= new Date(b.rateLimitObservedAt!).getTime() ? a : b
    )
  }, [connections])

  const handleConnect = async (values: ConnectFormValues) => {
    const res = await fetch("/api/osta/channels/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: CONNECT_TO.id, ...values }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not connect")
      return
    }
    toast.success(`Connected "${values.name}"`)
    setConnectOpen(false)
    connectForm.reset()
    await load()
  }

  const handleReauth = async (values: ReauthFormValues) => {
    if (!reauthFor) return
    const res = await fetch(`/api/osta/channels/connections/${reauthFor.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not re-authorize")
      return
    }
    toast.success("Credentials replaced")
    setReauthFor(null)
    reauthForm.reset()
    await load()
  }

  const handleTest = async (c: PlatformConnection) => {
    setBusyId(c.id)
    try {
      const res = await fetch(`/api/osta/channels/connections/${c.id}/test`, { method: "POST" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Could not run the check")
        return
      }
      if (data.connection?.status === "CONNECTED") toast.success("Connection is healthy")
      else toast.error(data.connection?.lastError ?? "Connection is not healthy")
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const handleSetPauseThreshold = async (connectionId: string, threshold: number | null) => {
    const res = await fetch(`/api/osta/channels/connections/${connectionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rateLimitPauseThreshold: threshold }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not save")
      return false
    }
    toast.success(threshold === null ? "Self-throttle disabled" : `Will pause at ${threshold} credits remaining`)
    await load()
    return true
  }

  const handleGenerateWebhook = async (c: PlatformConnection) => {
    // Regenerating is a rotation: the URL already pasted into Beds24 dies the moment the
    // new one is minted. Make the operator say so out loud first.
    if (c.hasWebhook) {
      const vendor = getProviderInfo(c.provider).displayName
      const ok = await confirm({
        title: `Replace the webhook URL for "${c.name}"?`,
        description:
          `The URL currently configured in ${vendor} stops working immediately. Paste the new URL into ${vendor}'s webhook settings right after — bookings fall back to polling until you do.`,
        confirmLabel: "Replace URL",
        destructive: true,
      })
      if (!ok) return
    }
    setBusyId(c.id)
    try {
      const res = await fetch(`/api/osta/channels/connections/${c.id}/webhook`, { method: "POST" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Could not generate the webhook URL")
        return
      }
      setMintedWebhook({ connectionName: c.name, url: `${window.location.origin}${data.path}`, provider: c.provider })
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const handleSetPollLookback = async (connectionId: string, hours: number | null) => {
    const res = await fetch(`/api/osta/channels/connections/${connectionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pollLookbackHours: hours }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not save")
      return false
    }
    toast.success(hours === null ? "Poll window reset to the 48h default" : `Poll now looks back ${hours}h`)
    await load()
    return true
  }

  const handleResync = async () => {
    if (!resyncFor) return
    const hours = Number(resyncHours)
    if (!Number.isInteger(hours) || hours < 1) {
      toast.error("Enter a whole number of hours")
      return
    }
    setResyncBusy(true)
    setResyncResult(null)
    try {
      const res = await fetch(`/api/osta/channels/connections/${resyncFor.id}/resync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hours }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Could not run the resync")
        return
      }
      if (data.poll?.status !== "POLLED") {
        // A reachable-but-failing connection is a recorded outcome, not an HTTP error —
        // surface the recorded reason rather than a generic failure.
        setResyncResult(`Could not poll: ${data.poll?.reason ?? "unknown reason"}`)
        return
      }
      setResyncResult(
        `${data.poll.received} received — ${data.poll.created} new, ${data.poll.updated} updated, ` +
          `${data.converted} converted to reservations` +
          (data.poll.overbookings > 0 ? `, ${data.poll.overbookings} OVERBOOKING(S) flagged` : "")
      )
      await load()
    } finally {
      setResyncBusy(false)
    }
  }

  const handleDelete = async (c: PlatformConnection) => {
    const ok = await confirm({
      title: `Remove "${c.name}" from ${c.property.name} (${c.enterprise.name})?`,
      description:
        `The stored credentials are deleted. Reconnecting needs a new invite code from the master ${getProviderInfo(c.provider).displayName} account.`,
      confirmLabel: "Remove",
      destructive: true,
    })
    if (!ok) return
    const res = await fetch(`/api/osta/channels/connections/${c.id}`, { method: "DELETE" })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      toast.error(data.error ?? "Could not remove the connection")
      return
    }
    toast.success("Connection removed")
    await load()
  }

  const copyMintedUrl = async () => {
    if (!mintedWebhook) return
    await navigator.clipboard.writeText(mintedWebhook.url)
    toast.success("Webhook URL copied")
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    )
  }

  if (loadError) {
    return <ErrorState onRetry={() => void load()} />
  }

  return (
    <div className="space-y-4">
      {/* Account-wide credit pool — one master Beds24 account means every connection
          below draws from this single budget. */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">Shared API credit pool</CardTitle>
        </CardHeader>
        <CardContent>
          {latestPool ? (
            <p className="text-sm">
              <span className="text-2xl font-bold">
                {latestPool.rateLimitRemaining} / {latestPool.rateLimitTotal}
              </span>{" "}
              <span className="text-muted-foreground">
                credits remaining, as last observed {formatDateTime(latestPool.rateLimitObservedAt)} (via &ldquo;
                {latestPool.name}&rdquo;). All connections share the master account&rsquo;s pool — set a pause
                threshold on each so one busy property cannot starve the rest.
              </span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Not yet observed — shown after the first real API call by any connection.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-stretch">
        <p className="text-sm text-muted-foreground">
          One connection per customer property, each from an invite code generated in {MASTER_ACCOUNT}.
          Credentials are encrypted at rest and never shown again after saving.
        </p>
        {canManage && (
          <Button onClick={() => setConnectOpen(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Connect a property
          </Button>
        )}
      </div>

      {connections.length === 0 ? (
        <EmptyState
          icon={ArrowLeftRight}
          title="No connections run by Uppsolut yet"
          description={`When a customer requests a property's connection, generate an invite code in ${MASTER_ACCOUNT} and connect that property here.`}
        />
      ) : (
        <div className="space-y-3">
          {connections.map((c) => (
            <Card key={c.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                      {c.name}
                      <ConnectionBadge status={c.status} />
                      {c.hasWebhook ? (
                        <Badge variant="secondary">Webhook set</Badge>
                      ) : (
                        <Badge variant="outline">No webhook</Badge>
                      )}
                    </CardTitle>
                    <CardDescription className="flex items-center gap-1.5">
                      <Building2 className="h-3.5 w-3.5" />
                      {c.property.name} · {c.enterprise.name}
                      <span aria-hidden>·</span>
                      {getProviderInfo(c.provider).displayName} property {c.externalPropertyId ?? "—"}
                    </CardDescription>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 flex-wrap justify-end gap-2">
                      <Button variant="outline" size="sm" onClick={() => void handleTest(c)} disabled={busyId === c.id}>
                        <RefreshCw className={`h-4 w-4 mr-2 ${busyId === c.id ? "animate-spin" : ""}`} />
                        Check
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleGenerateWebhook(c)}
                        disabled={busyId === c.id}
                      >
                        <ClipboardList className="h-4 w-4 mr-2" />
                        {c.hasWebhook ? "Replace webhook URL" : "Generate webhook URL"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setResyncResult(null)
                          setResyncHours("168")
                          setResyncFor(c)
                        }}
                      >
                        <ArrowLeftRight className="h-4 w-4 mr-2" />
                        Deep resync
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setReauthFor(c)}>
                        <KeyRound className="h-4 w-4 mr-2" />
                        Re-authorize
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => void handleDelete(c)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                  <div className="flex justify-between gap-4 sm:block">
                    <dt className="text-muted-foreground">Last checked</dt>
                    <dd className="font-medium">{formatDateTime(c.lastHealthCheckAt)}</dd>
                  </div>
                  <div className="flex justify-between gap-4 sm:block">
                    <dt className="text-muted-foreground">Credentials last refreshed</dt>
                    <dd className="font-medium">{formatDateTime(c.lastTokenRefreshAt)}</dd>
                  </div>
                </dl>

                {c.hasCredentials && c.daysUntilRefreshTokenExpiry !== null && (
                  <div
                    className={`rounded-md border px-3 py-2 text-sm ${
                      c.daysUntilRefreshTokenExpiry <= 0
                        ? "border-destructive/30 bg-destructive-muted text-destructive"
                        : c.needsKeepAlive
                          ? "border-border bg-muted text-foreground"
                          : "border-border text-muted-foreground"
                    }`}
                  >
                    {c.daysUntilRefreshTokenExpiry <= 0 ? (
                      <>
                        Credentials have been idle longer than {c.refreshTokenIdleDays} days and will no longer work.
                        Re-authorize with a new invite code.
                      </>
                    ) : (
                      <>
                        Credentials expire in {c.daysUntilRefreshTokenExpiry} day
                        {c.daysUntilRefreshTokenExpiry === 1 ? "" : "s"} if unused. Running a check keeps them alive.
                      </>
                    )}
                  </div>
                )}

                {c.lastError && (
                  <p className="text-sm text-destructive">
                    <span className="font-medium">Last error:</span> {c.lastError}
                  </p>
                )}

                <RateLimitPanel c={c} canManage={canManage} onSave={(v) => handleSetPauseThreshold(c.id, v)} />
                <PollWindowRow c={c} canManage={canManage} onSave={(v) => handleSetPollLookback(c.id, v)} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {enterpriseConnections.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Connected by the enterprise</CardTitle>
            <CardDescription>
              These properties run their own channel-manager account from their Hub. Only whether each connection is running is
              shown here; its checks, errors and logs are the enterprise&rsquo;s.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y border-t">
              {enterpriseConnections.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{c.property.name}</span>{" "}
                    <span className="text-muted-foreground">· {c.enterprise.name}</span>
                  </span>
                  <StatusBadge label={c.running ? "Running" : "Not running"} tone={c.running ? "success" : "neutral"} dot />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Connect a customer property */}
      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect a customer property</DialogTitle>
            <DialogDescription>
              Use {MASTER_ACCOUNT}, and restrict the invite code to this property. {CONNECT_TO.inviteCodeHelp}
            </DialogDescription>
          </DialogHeader>
          <Form {...connectForm}>
            <form onSubmit={connectForm.handleSubmit(handleConnect)} className="space-y-4">
              <FormField
                control={connectForm.control}
                name="propertyId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Property</FormLabel>
                    <FormControl>
                      <SearchableSelect
                        value={field.value}
                        onChange={(v) => field.onChange(v ?? "")}
                        placeholder="Select property..."
                        options={properties
                          .filter((p) => !connections.some((c) => c.property.id === p.id) && !enterpriseConnections.some((c) => c.property.id === p.id))
                          .map((p) => ({ label: `${p.name} (${p.code}) — ${p.enterpriseName}`, value: p.id }))}
                      />
                    </FormControl>
                    <FormDescription>The customer property this connection serves. A property has one connection.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={connectForm.control}
                name="externalPropertyId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{CONNECT_TO.displayName} property ID</FormLabel>
                    <FormControl>
                      <Input placeholder={CONNECT_TO.propertyIdExample} autoComplete="off" {...field} />
                    </FormControl>
                    <FormDescription>The property&rsquo;s id in {MASTER_ACCOUNT}.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={connectForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Connection name</FormLabel>
                    <FormControl>
                      <Input placeholder={`e.g. ${CONNECT_TO.displayName} — Veyo Beach Resort`} {...field} />
                    </FormControl>
                    <FormDescription>Only used to tell connections apart.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={connectForm.control}
                name="inviteCode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Invite code</FormLabel>
                    <FormControl>
                      <Input placeholder="Paste the invite code" autoComplete="off" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setConnectOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={connectForm.formState.isSubmitting}>
                  {connectForm.formState.isSubmitting ? "Connecting..." : "Connect"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Re-authorize */}
      <Dialog open={reauthFor !== null} onOpenChange={(o) => !o && setReauthFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Re-authorize &ldquo;{reauthFor?.name}&rdquo;</DialogTitle>
            <DialogDescription>
              Replaces the stored credentials with a new invite code from the master account. Use this when
              the existing credentials have lapsed — expired credentials cannot be revived by re-checking.
            </DialogDescription>
          </DialogHeader>
          <Form {...reauthForm}>
            <form onSubmit={reauthForm.handleSubmit(handleReauth)} className="space-y-4">
              <FormField
                control={reauthForm.control}
                name="inviteCode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>New invite code</FormLabel>
                    <FormControl>
                      <Input placeholder="Paste the new invite code" autoComplete="off" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setReauthFor(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={reauthForm.formState.isSubmitting}>
                  {reauthForm.formState.isSubmitting ? "Saving..." : "Replace credentials"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Deep resync — the recovery path for an outage LONGER than the routine poll
          window. One-off: the window applies to this poll only, nothing is persisted. */}
      <Dialog
        open={resyncFor !== null}
        onOpenChange={(o) => {
          if (!o && !resyncBusy) setResyncFor(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deep resync &ldquo;{resyncFor?.name}&rdquo;</DialogTitle>
            <DialogDescription>
              Re-reads every booking the channel manager modified in the window below and converts the recovered ones. Safe to
              repeat — already-known bookings update in place, never duplicate. Large windows spend more shared API
              credits.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Label htmlFor="deep-resync-hours" className="text-sm shrink-0">
              Look back
            </Label>
            <Input
              id="deep-resync-hours"
              type="number"
              min={1}
              step={1}
              className="h-9 w-28"
              value={resyncHours}
              onChange={(e) => setResyncHours(e.target.value)}
              disabled={resyncBusy}
            />
            <span className="text-sm text-muted-foreground">hours (168 = 7 days, 720 = 30 days)</span>
          </div>
          {resyncResult && (
            <div className="rounded-md border border-border bg-muted p-3 text-sm" role="status">
              {resyncResult}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setResyncFor(null)} disabled={resyncBusy}>
              Close
            </Button>
            <Button type="button" onClick={() => void handleResync()} disabled={resyncBusy}>
              <RefreshCw className={`h-4 w-4 mr-2 ${resyncBusy ? "animate-spin" : ""}`} />
              {resyncBusy ? "Resyncing..." : "Run resync"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Show-once webhook URL. Closing this dialog is the last time the URL is visible
          anywhere — only its hash is stored, so there is nothing to reveal later. */}
      <Dialog open={mintedWebhook !== null} onOpenChange={(o) => !o && setMintedWebhook(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Webhook URL for &ldquo;{mintedWebhook?.connectionName}&rdquo;</DialogTitle>
            <DialogDescription>
              Copy this now and paste it into {mintedWebhook ? getProviderInfo(mintedWebhook.provider).displayName : ""}&rsquo;s booking-webhook settings — it is shown only once and
              cannot be recovered, only replaced.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border border-border bg-muted p-3">
            <code className="block break-all text-xs">{mintedWebhook?.url}</code>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setMintedWebhook(null)}>
              Done
            </Button>
            <Button type="button" onClick={() => void copyMintedUrl()}>
              <ClipboardList className="h-4 w-4 mr-2" />
              Copy URL
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

