"use client"

import { useRouter } from "next/navigation"
import { Card, CardContent } from "@/components/ui/card"
import { type Connection, LocalDateTime, PollWindowRow, RateLimitPanel } from "@/components/osta/channels/connection-shared"
import { getProviderInfo } from "@/lib/channels/providers/info"
import { toast } from "@/lib/toast"

/** What is wrong with a connection, if anything, and its two safety settings. */
export function ConnectionOverview({ connection: c, canManage }: { connection: Connection; canManage: boolean }) {
  const router = useRouter()
  const vendor = getProviderInfo(c.provider).displayName

  const save = async (payload: Record<string, number | null>) => {
    const res = await fetch(`/api/osta/channels/connections/${c.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      toast.error((await res.json().catch(() => ({}))).error ?? "Could not save")
      return false
    }
    toast.success("Saved")
    router.refresh()
    return true
  }

  const problem = c.retired
    ? `${vendor} is no longer supported. Nothing is sent or received. Disconnect this hotel, then connect it again through a supported channel manager.`
    : c.blockedByLicence
      ? `The ${vendor} add-on is off for ${c.enterprise.name}. Rooms and prices are not sent and bookings are not fetched, so the channels keep selling what they last had. Switch the add-on on, or close the hotel in ${vendor}.`
      : c.lastError

  return (
    <div className="space-y-4">
      {problem && <p className="rounded-md border border-destructive/30 bg-destructive-muted px-3 py-2 text-sm text-destructive">{problem}</p>}
      <Card>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {([
              ["Channel manager", vendor],
              [`Hotel in ${vendor}`, c.externalPropertyId ?? "—"],
              ["Connection name", c.name],
              ["Last checked", <LocalDateTime key="checked" iso={c.lastHealthCheckAt} />],
            ] as [string, React.ReactNode][]).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {!c.retired && (
        <div className="grid gap-4 lg:grid-cols-2">
          <PollWindowRow c={c} canManage={canManage} onSave={(pollLookbackHours) => save({ pollLookbackHours })} />
          <RateLimitPanel c={c} canManage={canManage} onSave={(rateLimitPauseThreshold) => save({ rateLimitPauseThreshold })} />
        </div>
      )}
    </div>
  )
}
