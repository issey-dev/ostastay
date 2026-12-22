"use client"

import { useCallback, useEffect, useState } from "react"
import { CheckCircle2, DollarSign, RefreshCw, XCircle } from "@/components/icons"
import { useConfirm } from "@/components/providers/confirm-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/lib/toast"

type Readiness = {
  live: boolean
  ready: boolean
  checks: { id: string; passed: boolean; summary: string; action: string | null }[]
}

// For a channel manager that holds a hotel back until it is switched on once: its own checks, and
// the two steps that get there (src/lib/channels/go-live.ts). Nothing is published before Go live.
export function GoLiveCard({
  linkId,
  propertyName,
  providerName,
  mappingReady,
  canManage,
  onLive,
}: {
  linkId: string
  propertyName: string
  providerName: string
  mappingReady: boolean
  canManage: boolean
  onLive: () => Promise<void>
}) {
  const confirm = useConfirm()
  const [state, setState] = useState<Readiness | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<"check" | "SEND_PRICES" | "GO_LIVE" | null>("check")
  const url = `/api/osta/channels/links/${linkId}/go-live`

  const check = useCallback(async () => {
    setBusy("check")
    const res = await fetch(url).catch(() => null)
    const data = await res?.json().catch(() => ({}))
    setError(res?.ok ? null : (data?.error ?? "Could not read the checks"))
    if (res?.ok) setState(data)
    setBusy(null)
  }, [url])
  useEffect(() => {
    void check()
  }, [check])

  const run = async (action: "SEND_PRICES" | "GO_LIVE") => {
    setBusy(action)
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => null)
    const data = await res?.json().catch(() => ({}))
    if (!res?.ok) toast.error(data?.error ?? "That did not work")
    else if (action === "SEND_PRICES") {
      if (data.refused) toast.error(`${providerName} did not take every price: ${data.refused}`)
      else toast.success("A year of prices sent")
    } else if (data.push?.status === "SENT" || data.push?.status === "PUSHED") toast.success(`${propertyName} is live`)
    else if (data.push?.status === "PARTIAL") toast.error(`${propertyName} is live, but ${providerName} did not take everything: ${data.push.reason ?? "see the last push"}`)
    else toast.error(`${propertyName} is live, but rooms and prices were not sent: ${data.push?.reason ?? "unknown reason"}. Send them from the Inventory tab`)
    await check()
    if (action === "GO_LIVE" && res?.ok) await onLive()
  }

  const goLive = async () => {
    const ok = await confirm({
      title: `Go live with ${providerName}?`,
      description: `${propertyName}'s rooms and prices go on sale on every channel connected in ${providerName}, and sharing is turned on. ${providerName} cannot be switched back; you can only turn sharing off here.`,
      confirmLabel: "Go live",
    })
    if (ok) await run("GO_LIVE")
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3 max-sm:flex-col">
          <div className="min-w-0">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              Going live
              {state && (state.live ? <Badge variant="default">Live</Badge> : <Badge variant="secondary">Not live yet</Badge>)}
            </CardTitle>
            <CardDescription>
              {!state
                ? `Whether ${providerName} publishes this property.`
                : state.live
                ? `${providerName} publishes what this property shares.`
                : `${providerName} publishes nothing until its checks pass and this property goes live.`}
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => void check()} disabled={busy !== null}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Check again
          </Button>
        </div>
      </CardHeader>
      {(error || !state?.live) && (
        <CardContent className="space-y-4">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!state && !error && <Skeleton className="h-24 w-full" />}
          {state && !state.live && (
            <ul className="space-y-2">
              {state.checks.map((c) => (
                <li key={c.id} className="flex gap-2 text-sm">
                  {/* The colour goes on a wrapper: these icons draw in their parent's colour. */}
                  <span className={c.passed ? "text-success" : "text-destructive"}>
                    {c.passed ? <CheckCircle2 className="mt-0.5 h-4 w-4" /> : <XCircle className="mt-0.5 h-4 w-4" />}
                  </span>
                  <span className="min-w-0">
                    {c.summary}
                    {!c.passed && c.action && <span className="block text-muted-foreground">{c.action}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {state && !state.live && canManage && (
            <>
              {!mappingReady && <p className="text-sm text-muted-foreground">Map the room types and rate plans first.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => void run("SEND_PRICES")} disabled={busy !== null || !mappingReady}>
                  <DollarSign className="mr-2 h-4 w-4" />
                  {busy === "SEND_PRICES" ? "Sending..." : "Send a year of prices"}
                </Button>
                <Button onClick={() => void goLive()} disabled={busy !== null || !mappingReady || !state.ready}>
                  {busy === "GO_LIVE" ? "Going live..." : "Go live"}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      )}
    </Card>
  )
}
