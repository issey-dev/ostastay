"use client"

import { EmptyState } from "@/components/ui/empty-state"
import { Fragment, useCallback, useEffect, useState } from "react"
import { format } from "date-fns"
import type { DateRange } from "react-day-picker"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { DatePicker } from "@/components/ui/date-picker"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/ui/error-state"
import { useConfirm } from "@/components/providers/confirm-provider"
import { toast } from "@/lib/toast"

// Shows exactly what WOULD be published for a link, without publishing anything.
//
// This is the cheap moment to catch a mapping mistake. Once sharing is on, the next thing
// that notices a wrong number is an OTA — and by then it has either sold a room that does
// not exist or hidden one that does.
//
// Shared by both the Inventory tab (framed as "resync availability") and the Rate Plan tab
// (framed as "send prices") — Beds24 has no separate rates endpoint; availability and prices
// for a room always travel together in one calendar payload (providers/beds24/payload.ts), so
// there is genuinely one push to preview and send, not two.

const DAY_MS = 86_400_000

function defaultRange(): DateRange {
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  const to = new Date(from.getTime() + 13 * DAY_MS)
  return { from, to }
}

/** Nights spanned by an inclusive [from, to] calendar selection. */
function nightsIn(range: DateRange): number {
  if (!range.from || !range.to) return 14
  return Math.round((range.to.getTime() - range.from.getTime()) / DAY_MS) + 1
}

type Night = { date: string; available: number; closed: boolean; prices: Record<string, number> }
type RoomTypePlan = {
  roomTypeId: string
  roomTypeName: string
  roomTypeCode: string
  externalRoomId: string
  nights: Night[]
}
type Plan = {
  propertyName: string
  externalPropertyId: string
  syncEnabled: boolean
  unpricedNights: "CLOSED" | "LEFT_AS_IS"
  from: string
  to: string
  roomTypes: RoomTypePlan[]
  excluded: { roomTypeId: string; roomTypeName: string; reason: string }[]
}

function shortDate(iso: string) {
  const [, m, d] = iso.split("-")
  return `${d}/${m}`
}

// Every channel rate id that appears on ANY night for this room type. Derived from the
// nights rather than assumed, so a rate priced on only some dates still gets a row —
// otherwise its partially-priced nights would be invisible.
function rateIdsFor(rt: RoomTypePlan): string[] {
  const ids = new Set<string>()
  for (const n of rt.nights) for (const id of Object.keys(n.prices)) ids.add(id)
  return [...ids].sort()
}

export function AvailabilityPreview({
  linkId,
  propertyName,
  canPush,
  open,
  onOpenChange,
  title,
  description,
  actionLabel = "Send now",
}: {
  linkId: string
  propertyName: string
  canPush: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Overrides for how the Rate Plan tab frames this as "send prices" rather than a generic
   *  availability resync — same dialog, same push, different words for what the operator
   *  is actually here to do. */
  title?: string
  description?: string
  actionLabel?: string
}) {
  const confirm = useConfirm()
  const [range, setRange] = useState<DateRange>(defaultRange)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [pushing, setPushing] = useState(false)

  const load = useCallback(async () => {
    if (!range.from) return
    setLoading(true)
    setFailed(false)
    try {
      const from = format(range.from, "yyyy-MM-dd")
      const res = await fetch(`/api/hub/property-links/${linkId}/preview?from=${from}&days=${nightsIn(range)}`)
      if (!res.ok) throw new Error("failed")
      setPlan(await res.json())
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [linkId, range])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  // Parsed with an explicit local midnight — a bare "yyyy-MM-dd" parses as UTC and can
  // land on the wrong calendar day once shifted to the browser's local time.
  const handleFromChange = (v: string) =>
    setRange((r) => ({ ...r, from: v ? new Date(`${v}T00:00:00`) : undefined }))
  const handleToChange = (v: string) =>
    setRange((r) => ({ ...r, to: v ? new Date(`${v}T00:00:00`) : undefined }))

  const handlePush = async () => {
    if (!range.from) return
    // Confirmed because this is the one control in the Hub whose effect is immediately
    // visible to the public — the numbers above go live on booking sites.
    const ok = await confirm({
      title: `Send this to the channel manager?`,
      description: `${propertyName}'s ${plan?.roomTypes.length ? "availability and prices" : "data"} for the selected dates will be published to the connected booking channels straight away.`,
      confirmLabel: "Send now",
    })
    if (!ok) return

    setPushing(true)
    try {
      const from = format(range.from, "yyyy-MM-dd")
      const res = await fetch(
        `/api/hub/property-links/${linkId}/push?from=${from}&days=${nightsIn(range)}`,
        { method: "POST" }
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Could not push")
        return
      }
      if (data.status === "PUSHED") {
        toast.success(`Sent ${data.roomTypeCount} room type(s), ${data.nightCount} nights`)
      } else if (data.status === "SENT") {
        toast.success(`Sent ${data.roomTypeCount} room type(s), ${data.nightCount} nights. ${data.reason}`)
      } else {
        // SKIPPED and FAILED both arrive as 200 — the request succeeded, the push did not.
        toast.error(data.reason ?? `Not sent (${data.status})`)
      }
    } finally {
      setPushing(false)
    }
  }

  return (
    // A side sheet, not a dialog (DESKTOP_PLAN D10): a nights-by-room-type grid wants all
    // the width it can get, and a full-height panel gives it that without a 7xl modal.
    // Full width on a phone (ui/sheet.tsx).
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[min(1200px,95vw)]"
      >
        <SheetHeader className="p-4 pb-0 pr-12">
          <SheetTitle>{title ?? `What would be sent — ${propertyName}`}</SheetTitle>
          <SheetDescription>
            {description ?? "Pick a date range, computed from live inventory. Nothing is sent by opening this."}
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-wrap items-end gap-3 p-4 pb-0">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">From</Label>
            <DatePicker value={range.from} onChange={handleFromChange} maxDate={range.to} className="w-[160px]" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">To</Label>
            <DatePicker value={range.to} onChange={handleToChange} minDate={range.from} className="w-[160px]" />
          </div>
        </div>

        {/* The only scrolling region — header, date fields, and the send action stay put
            regardless of how many nights or room types the table ends up with. */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {loading && <Skeleton className="h-48 w-full" />}
          {failed && <ErrorState onRetry={() => void load()} />}

          {!loading && !failed && plan && (
            <div className="space-y-4">
              {!plan.syncEnabled && (
                <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
                  Sharing is currently off for this property — this is what would be sent once it is on.
                </p>
              )}

              {plan.roomTypes.length === 0 ? (
                <EmptyState size="inline" title="No room types would be published." />
              ) : (
                // A date-by-room-type grid, same shape as the tape chart — it doesn't
                // reduce to card-stacking cleanly (the point is comparing nights across
                // rows), so this stays a real table with horizontal scroll and a sticky
                // first column for identity, per DESIGN_PLAN §4.2, at every viewport.
                <div className="overflow-x-auto rounded-md border border-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/50">
                        <th className="sticky left-0 z-[var(--z-sticky)] bg-muted/50 p-2 text-left font-medium">Room type</th>
                        {plan.roomTypes[0].nights.map((n) => (
                          <th key={n.date} className="p-2 text-center font-medium tabular-nums">
                            {shortDate(n.date)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {plan.roomTypes.map((rt) => (
                        <Fragment key={rt.roomTypeId}>
                          <tr className="border-b border-border">
                            <td className="sticky left-0 z-[var(--z-sticky)] bg-card p-2">
                              <span className="font-medium">{rt.roomTypeName}</span>
                              <span className="ml-2 font-mono text-xs text-muted-foreground">
                                → {rt.externalRoomId}
                              </span>
                            </td>
                            {rt.nights.map((n) => (
                              <td
                                key={n.date}
                                className={`p-2 text-center tabular-nums ${
                                  n.closed
                                    ? "bg-destructive-muted font-semibold text-destructive"
                                    : n.available === 0
                                      ? "text-muted-foreground"
                                      : ""
                                }`}
                                // Closed and zero look different on purpose — they mean
                                // different things at the channel.
                                title={n.closed ? "Stop-sale — room type closed at the channel" : undefined}
                              >
                                {n.closed ? "×" : n.available}
                              </td>
                            ))}
                          </tr>
                          {/* One row per rate actually being sent for this room type. An
                              unpriced night shows "—" because no price is sent for it; what the
                              channel does then depends on the provider (plan.unpricedNights). */}
                          {rateIdsFor(rt).map((rateId) => (
                            <tr key={`${rt.roomTypeId}-${rateId}`} className="border-b border-border last:border-0">
                              <td className="sticky left-0 z-[var(--z-sticky)] bg-card py-1 pl-6 pr-2">
                                <span className="font-mono text-xs text-muted-foreground">{rateId}</span>
                              </td>
                              {rt.nights.map((n) => (
                                <td
                                  key={n.date}
                                  className="py-1 px-2 text-center text-xs tabular-nums text-muted-foreground"
                                >
                                  {n.prices[rateId] != null ? n.prices[rateId] : "—"}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                <span className="font-semibold text-destructive">×</span> = stop-sale, closed at the channel
                (distinct from 0, which means sold out but still listed). Indented rows are prices per channel
                rate; <span className="font-mono">—</span> means {plan.unpricedNights === "CLOSED"
                  ? "the night has no price, so that rate is closed at the channel until you set one."
                  : "no price is sent for that night, so the channel keeps whatever it already has."}
              </p>

              {plan.excluded.length > 0 && (
                <div>
                  <h4 className="mb-2 text-sm font-semibold">Not published</h4>
                  <ul className="space-y-1">
                    {plan.excluded.map((e) => (
                      <li key={e.roomTypeId} className="flex items-center gap-2 text-sm">
                        <Badge variant="secondary">{e.roomTypeName}</Badge>
                        <span className="text-muted-foreground">{e.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {!loading && !failed && plan && (
          <SheetFooter className="mt-0 flex-row justify-end border-t border-border max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
            {/* Sending is only offered when the operator has already turned sharing on —
                the push itself refuses otherwise, so offering it would just produce a
                confusing failure. */}
            <SheetClose render={<Button variant="outline" />}>Close</SheetClose>
            {canPush && plan.syncEnabled && plan.roomTypes.length > 0 && (
              <Button onClick={() => void handlePush()} disabled={pushing}>
                {pushing ? "Sending…" : actionLabel}
              </Button>
            )}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
