"use client"

import { useState } from "react"
import { DollarSign } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { MobileCard, MobileCardList } from "@/components/ui/mobile-card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { AvailabilityPreview } from "@/components/hub/availability-preview"
import type { ProviderInfo } from "@/lib/channels/providers/info"
import { MappingField } from "@/components/hub/mapping/mapping-field"
import type { RoomTypeMap } from "@/components/hub/mapping/room-type-tab"

export type RatePlanMap = {
  ratePlanId: string
  ratePlanName: string
  ratePlanCode: string
  externalRateId: string | null
  byRoomType: { roomTypeId: string; externalRateId: string }[]
}

// External price slot ↔ rate plan, plus sending those prices for a chosen date range.
//
// Beds24 has no separate "push rates" endpoint — a room's availability and its sixteen
// numbered price slots travel together in one calendar payload (providers/beds24/payload.ts).
// "Send prices" here is the same push as the Inventory tab's "resync availability", just
// framed for what this tab's operator actually came to do.
export function RatePlanTab({
  provider,
  linkId,
  propertyName,
  ratePlans,
  roomTypes,
  catalogRates,
  canManage,
  onPatch,
}: {
  provider: ProviderInfo
  linkId: string
  propertyName: string
  ratePlans: RatePlanMap[]
  /** Set when each external rate belongs to one room type: a plan is then mapped once per room type. */
  roomTypes: RoomTypeMap[] | null
  /** The channel manager's own rates to pick from, or null to type ids. */
  catalogRates: { id: string; name: string; roomTypeId: string | null }[] | null
  canManage: boolean
  onPatch: (payload: Record<string, unknown>, successMessage?: string) => Promise<boolean>
}) {
  const [sendOpen, setSendOpen] = useState(false)

  const mappedRooms = roomTypes?.filter((rt) => rt.isActive && rt.externalRoomId) ?? null
  const toOptions = (rates: typeof catalogRates) => rates?.map((r) => ({ label: r.name, value: r.id, keywords: r.id })) ?? null
  const rows = ratePlans.flatMap((rp) =>
    mappedRooms
      ? mappedRooms.map((rt) => ({
          key: `${rp.ratePlanId}-${rt.roomTypeId}`,
          plan: rp,
          room: rt as RoomTypeMap | null,
          value: rp.byRoomType.find((m) => m.roomTypeId === rt.roomTypeId)?.externalRateId ?? "",
          options: toOptions(catalogRates?.filter((r) => r.roomTypeId === rt.externalRoomId) ?? null),
          target: { ratePlanId: rp.ratePlanId, roomTypeId: rt.roomTypeId } as Record<string, string>,
        }))
      : [{ key: rp.ratePlanId, plan: rp, room: null, value: rp.externalRateId ?? "", options: toOptions(catalogRates), target: { ratePlanId: rp.ratePlanId } }]
  )

  return (
    <div className="space-y-5">
      {ratePlans.length === 0 ? (
        <p className="text-sm text-muted-foreground">This property has no rate plans to map yet.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Map the room types first. Each rate plan is then mapped once for every mapped room type.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {provider.rateMappingHelp}
          </p>
          {/* Phone view — the mapping input needs its own row width to be usable with a
              thumb, so each rate plan becomes a small card. */}
          <MobileCardList>
            {rows.map((row) => (
              <MobileCard
                key={row.key}
                title={row.plan.ratePlanName}
                subtitle={row.room ? row.room.roomTypeName : <span className="font-mono">{row.plan.ratePlanCode}</span>}
              >
                <MappingField
                  value={row.value}
                  options={row.options}
                  disabled={!canManage}
                  placeholder={provider.rateIdExample}
                  onSave={(v) => onPatch({ ...row.target, externalRateId: v }, "Mapping saved")}
                />
              </MobileCard>
            ))}
          </MobileCardList>

          <div className="hidden overflow-x-auto rounded-md border border-border md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rate plan</TableHead>
                  {mappedRooms && <TableHead>Room type</TableHead>}
                  <TableHead>{provider.rateIdColumn}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell>
                      <span className="text-sm font-medium">{row.plan.ratePlanName}</span>
                      <span className="ml-2 font-mono text-xs text-muted-foreground">{row.plan.ratePlanCode}</span>
                    </TableCell>
                    {row.room && <TableCell className="text-sm">{row.room.roomTypeName}</TableCell>}
                    <TableCell>
                      <MappingField
                        value={row.value}
                        options={row.options}
                        disabled={!canManage}
                        placeholder={provider.rateIdExample}
                        onSave={(v) => onPatch({ ...row.target, externalRateId: v }, "Mapping saved")}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      <div className="flex flex-col items-start gap-3 rounded-md border border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h4 className="text-sm font-semibold">Send prices for a date range</h4>
          <p className="text-sm text-muted-foreground">
            Push what&rsquo;s configured in the PMS for the mapped rate plans, for any date range you choose.
          </p>
        </div>
        <Button variant="outline" className="w-full sm:w-auto" onClick={() => setSendOpen(true)}>
          <DollarSign className="h-4 w-4 mr-2" />
          Send prices
        </Button>
      </div>

      {sendOpen && (
        <AvailabilityPreview
          linkId={linkId}
          propertyName={propertyName}
          canPush={canManage}
          open={sendOpen}
          onOpenChange={setSendOpen}
          title={`Prices to send — ${propertyName}`}
          description="Pick a date range. Availability travels with prices in the same push — nothing is sent by opening this."
          actionLabel="Send prices"
        />
      )}
    </div>
  )
}
