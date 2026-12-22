"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeftRight, RefreshCw, Trash2 } from "@/components/icons"
import { ActionBar } from "@/components/ui/action-bar"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useConfirm } from "@/components/providers/confirm-provider"
import type { Connection } from "@/components/osta/channels/connection-shared"
import { getProviderInfo } from "@/lib/channels/providers/info"
import { toast } from "@/lib/toast"

/** Check, read older bookings again, and disconnect. A retired connection can only be disconnected. */
export function ConnectionActions({ connection: c, canManage, canDelete }: { connection: Connection; canManage: boolean; canDelete: boolean }) {
  const router = useRouter()
  const confirm = useConfirm()
  const [checking, setChecking] = useState(false)
  const [resyncOpen, setResyncOpen] = useState(false)
  const url = `/api/osta/channels/connections/${c.id}`
  const vendor = getProviderInfo(c.provider).displayName

  const check = async () => {
    setChecking(true)
    try {
      const res = await fetch(`${url}/test`, { method: "POST" })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.connection?.status === "CONNECTED") toast.success("The connection works")
      else toast.error(data.connection?.lastError ?? data.error ?? "The connection does not work")
      router.refresh()
    } finally {
      setChecking(false)
    }
  }

  const disconnect = async () => {
    const ok = await confirm({
      title: `Disconnect ${c.property.name}?`,
      description:
        `Its mapping and the list of bookings received through ${vendor} are deleted. Reservations already made from them stay. ` +
        `The hotel stays open in ${vendor} and keeps selling what it last had, so close it there too.`,
      confirmLabel: "Disconnect",
      destructive: true,
    })
    if (!ok) return
    const res = await fetch(url, { method: "DELETE" })
    if (!res.ok) {
      toast.error((await res.json().catch(() => ({}))).error ?? "Could not disconnect")
      return
    }
    toast.success(`${c.property.name} is disconnected`)
    router.push("/osta/channel-manager")
  }

  const live = canManage && !c.retired
  return (
    <>
      <ActionBar
        secondary={
          live && (
            <Button variant="outline" onClick={() => void check()} disabled={checking}>
              <RefreshCw className={`h-4 w-4 mr-2 ${checking ? "animate-spin" : ""}`} />
              Check
            </Button>
          )
        }
        more={[
          ...(live ? [{ label: "Read older bookings again", icon: ArrowLeftRight, onSelect: () => setResyncOpen(true) }] : []),
          ...(canDelete ? [{ label: "Disconnect", icon: Trash2, destructive: true, onSelect: () => void disconnect() }] : []),
        ]}
      />
      {resyncOpen && <ResyncDialog url={url} onClose={() => setResyncOpen(false)} />}
    </>
  )
}

/** For an outage longer than the scheduled check's window. It applies to this one run only. */
function ResyncDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const router = useRouter()
  const [hours, setHours] = useState("168")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const valid = /^\d+$/.test(hours) && Number(hours) >= 1 && Number(hours) <= 720

  const run = async () => {
    setBusy(true)
    setResult(null)
    try {
      const res = await fetch(`${url}/resync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hours: Number(hours) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Could not read the bookings")
        return
      }
      const { poll, converted } = data
      setResult(
        poll.status !== "POLLED"
          ? `Could not read the bookings: ${poll.reason ?? "unknown reason"}`
          : `${poll.received} received: ${poll.created} new, ${poll.updated} updated, ${converted} turned into reservations` +
              (poll.overbookings > 0 ? `, ${poll.overbookings} overbooked` : "")
      )
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Read older bookings again</DialogTitle>
          <DialogDescription>
            Fetches every booking that changed in this period and makes the missing reservations. It is safe to repeat: a booking already
            known is updated, never duplicated.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Label htmlFor="resync-hours" className="shrink-0 text-sm">Look back</Label>
            <Input id="resync-hours" type="number" min={1} max={720} className="h-9 w-28" value={hours} onChange={(e) => setHours(e.target.value)} disabled={busy} aria-invalid={!valid} />
            <span className="text-sm text-muted-foreground">hours (168 is 7 days)</span>
          </div>
          {!valid && <p className="text-sm text-destructive">Enter a whole number from 1 to 720 (30 days)</p>}
        </div>
        {result && <p className="rounded-md border border-border bg-muted p-3 text-sm" role="status">{result}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Close</Button>
          <Button onClick={() => void run()} disabled={busy || !valid}>{busy ? "Reading..." : "Read bookings"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
