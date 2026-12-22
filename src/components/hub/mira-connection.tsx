"use client"

import Link from "next/link"
import { useCallback, useEffect, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { DatePicker } from "@/components/ui/date-picker"
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { SubmitButton } from "@/components/ui/submit-button"
import { ErrorState } from "@/components/ui/error-state"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/lib/toast"
import { AlertTriangle, CheckCircle, Key, Send } from "@/components/icons"

// Hub > the property > Green Tax: the MIRA (MGIS) API connection. Rules: src/lib/mira/sync.ts.

type Status = {
  connection: {
    baseUrl: string
    keyHint: string | null
    autoSend: boolean
    sendFrom: string | null
    lastTestAt: string | null
    lastTestOk: boolean | null
    lastTestMessage: string | null
    lastSyncAt: string | null
    lastSyncSummary: string | null
  }
  counts: { sent: number; failed: number; incomplete: number }
  issues: { id: string; registrationNo: number; year: number; status: string; error: string | null; guestName: string; reservationId: string; confirmationNo: string }[]
  cancellations: { id: string; externalId: string; guestName: string | null; attempts: number; stopped: boolean; lastError: string | null; createdAt: string }[]
}

type TestResult = {
  ok: boolean
  message: string
  bookingMethods: { id: number; code: string | null; name: string | null }[]
  visaCategories: { id: number; code: string | null; name: string | null }[]
  ours: { bookingMethods: { id: number; name: string }[]; visaCategories: { id: number; name: string }[] }
}

const schema = z.object({
  baseUrl: z.string().trim().url("Enter a web address").refine((v) => v.startsWith("https://"), "Must start with https://"),
  apiKey: z.string().trim().max(500, "Too long"),
  autoSend: z.boolean(),
  sendFrom: z.string().nullable(),
})
type Values = z.infer<typeof schema>

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never")

export function MiraConnection({ propertyId, canManage, slug }: { propertyId: string; canManage: boolean; slug: string }) {
  const [data, setData] = useState<Status | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState<"test" | "send" | null>(null)
  const [test, setTest] = useState<TestResult | null>(null)

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: { baseUrl: "", apiKey: "", autoSend: false, sendFrom: null },
  })

  const load = useCallback(async () => {
    setError(false)
    try {
      const res = await fetch(`/api/hub/green-tax/mira?propertyId=${encodeURIComponent(propertyId)}`, { cache: "no-store" })
      if (!res.ok) throw new Error()
      const s: Status = await res.json()
      setData(s)
      form.reset({ baseUrl: s.connection.baseUrl, apiKey: "", autoSend: s.connection.autoSend, sendFrom: s.connection.sendFrom })
    } catch {
      setError(true)
    }
  }, [propertyId, form])

  useEffect(() => {
    load()
  }, [load])

  async function save(values: Values, extra: { clearKey?: boolean } = {}) {
    const res = await fetch("/api/hub/green-tax/mira", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId, ...values, apiKey: values.apiKey || undefined, ...extra }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(typeof body.error === "string" ? body.error : "Could not save the MIRA connection")
      return
    }
    toast.success(extra.clearKey ? "MIRA API key removed" : "MIRA connection saved")
    setTest(null)
    await load()
  }

  async function runTest() {
    setBusy("test")
    try {
      const res = await fetch("/api/hub/green-tax/mira/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ propertyId }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error ?? "Could not test the connection")
      else {
        setTest(body)
        if (body.ok) toast.success("Connected to MIRA")
        else toast.error(body.message)
      }
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function sendNow() {
    setBusy("send")
    try {
      const res = await fetch("/api/hub/green-tax/mira/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ propertyId }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error ?? "Could not send to MIRA")
      else if (body.failed) toast.error(`MIRA: ${body.summary}`)
      else toast.success(`MIRA: ${body.summary}${body.unchanged ? `, ${body.unchanged} already up to date` : ""}`)
      await load()
    } finally {
      setBusy(null)
    }
  }

  if (error) return <ErrorState title="Could not load the MIRA connection" onRetry={load} />
  if (!data) return <Skeleton className="h-64 w-full" />

  const c = data.connection
  const hasKey = !!c.keyHint

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Key className="h-4 w-4" /> MIRA connection
          </CardTitle>
          <CardDescription>
            Sends each guest registration to MIRA&apos;s Maldives Guest Information System (MGIS) with the API key MIRA issued to this
            property, and keeps it up to date until check-out.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <Badge variant={hasKey ? "outline" : "secondary"}>{hasKey ? `API key saved, ending ${c.keyHint}` : "No API key"}</Badge>
            {c.lastTestOk === true && <Badge variant="outline"><CheckCircle className="mr-1 h-3 w-3" /> Connected {when(c.lastTestAt)}</Badge>}
            {c.lastTestOk === false && <Badge variant="destructive">Last test failed {when(c.lastTestAt)}</Badge>}
            <Badge variant="outline">{c.autoSend ? "Automatic sending on" : "Automatic sending off"}</Badge>
            <Badge variant="outline">Last sent {when(c.lastSyncAt)}{c.lastSyncSummary ? `: ${c.lastSyncSummary}` : ""}</Badge>
          </div>
          {c.lastTestOk === false && c.lastTestMessage && <p className="text-sm text-destructive">{c.lastTestMessage}</p>}

          <Form {...form}>
            <form onSubmit={form.handleSubmit((v) => save(v))} className="grid gap-4 md:grid-cols-2">
              <FormField
                control={form.control}
                name="baseUrl"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>MIRA address</FormLabel>
                    <FormControl><Input {...field} disabled={!canManage} inputMode="url" /></FormControl>
                    <FormDescription>The test (UAT) address until MIRA gives you the live one.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="apiKey"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>API key</FormLabel>
                    <FormControl>
                      <Input {...field} type="password" autoComplete="off" disabled={!canManage} placeholder={hasKey ? `Saved, ending ${c.keyHint}. Enter a new key to replace it` : "Paste the key from MGIS"} />
                    </FormControl>
                    <FormDescription>Your MGIS primary user creates it in MGIS. It is stored encrypted and never shown again.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="sendFrom"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Send stays checking out from</FormLabel>
                    <FormControl>
                      <DatePicker value={field.value} onChange={(d) => field.onChange(d || null)} disabled={!canManage} placeholder="The day the connection was set up" />
                    </FormControl>
                    <FormDescription>Older stays are not sent. Use the MIRA Guest Upload report for those.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="autoSend"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Send automatically</FormLabel>
                    <div className="flex items-center gap-3 pt-1">
                      <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} disabled={!canManage} /></FormControl>
                      <span className="text-sm text-muted-foreground">New and changed registrations go to MIRA every few minutes.</span>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {canManage && (
                <div className="flex flex-wrap gap-2 md:col-span-2">
                  <SubmitButton pending={form.formState.isSubmitting} disabled={!form.formState.isValid}>Save</SubmitButton>
                  <Button type="button" variant="outline" onClick={runTest} disabled={!hasKey || busy !== null || form.formState.isDirty}>
                    {busy === "test" ? "Testing…" : "Test connection"}
                  </Button>
                  <Button type="button" variant="outline" onClick={sendNow} disabled={!hasKey || busy !== null || form.formState.isDirty}>
                    <Send className="mr-2 h-4 w-4" /> {busy === "send" ? "Sending…" : "Send now"}
                  </Button>
                  {hasKey && (
                    <Button type="button" variant="ghost" className="text-destructive" disabled={busy !== null} onClick={() => save({ ...form.getValues(), apiKey: "", autoSend: false }, { clearKey: true })}>
                      Remove key
                    </Button>
                  )}
                </div>
              )}
            </form>
          </Form>

          {test?.ok && (
            <div className="grid gap-4 md:grid-cols-2">
              {([["Booking methods", test.bookingMethods, test.ours.bookingMethods], ["Visa categories (Green Tax category)", test.visaCategories, test.ours.visaCategories]] as const).map(([title, theirs, ours]) => (
                <div key={title} className="space-y-2">
                  <p className="text-sm font-medium">{title}</p>
                  <Table>
                    <TableHeader><TableRow><TableHead>Id</TableHead><TableHead>MIRA&apos;s name</TableHead><TableHead>What we send it for</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {theirs.map((t) => {
                        const o = ours.find((x) => x.id === t.id)
                        return (
                          <TableRow key={t.id}>
                            <TableCell>{t.id}</TableCell>
                            <TableCell>{t.name ?? t.code ?? "—"}</TableCell>
                            <TableCell className={o ? "" : "text-muted-foreground"}>{o?.name ?? "Not used"}</TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {(data.counts.sent > 0 || data.issues.length > 0 || data.cancellations.length > 0) && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {data.issues.length || data.cancellations.length ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />} Sent to MIRA
            </CardTitle>
            <CardDescription>
              {data.counts.sent} sent · {data.counts.failed} refused · {data.counts.incomplete} waiting for guest details. Fix a guest&apos;s profile and it is sent again on the next run.
            </CardDescription>
          </CardHeader>
          {(data.issues.length > 0 || data.cancellations.length > 0) && (
            <CardContent className="space-y-4">
              {data.issues.length > 0 && (
                <Table>
                  <TableHeader><TableRow><TableHead>Reg No</TableHead><TableHead>Guest</TableHead><TableHead>Booking</TableHead><TableHead>Status</TableHead><TableHead>Why</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.issues.map((i) => (
                      <TableRow key={i.id}>
                        <TableCell>{i.registrationNo}/{i.year}</TableCell>
                        <TableCell>{i.guestName}</TableCell>
                        <TableCell><Link className="underline-offset-2 hover:underline" href={`/e/${slug}/dashboard/reservations/${i.reservationId}`}>{i.confirmationNo}</Link></TableCell>
                        <TableCell><Badge variant={i.status === "FAILED" ? "destructive" : "secondary"}>{i.status === "FAILED" ? "Refused" : "Incomplete"}</Badge></TableCell>
                        <TableCell className="max-w-md whitespace-normal text-sm">{i.error}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {data.cancellations.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium">Cancellations waiting to reach MIRA</p>
                  <Table>
                    <TableHeader><TableRow><TableHead>Guest</TableHead><TableHead>External id</TableHead><TableHead>Tries</TableHead><TableHead>Last answer</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {data.cancellations.map((x) => (
                        <TableRow key={x.id}>
                          <TableCell>{x.guestName ?? "—"}</TableCell>
                          <TableCell className="font-mono text-xs">{x.externalId}</TableCell>
                          <TableCell>{x.attempts}{x.stopped && <Badge variant="destructive" className="ml-2">Stopped: cancel it in MGIS</Badge>}</TableCell>
                          <TableCell className="max-w-md whitespace-normal text-sm">{x.lastError ?? "Not sent yet"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          )}
        </Card>
      )}
    </div>
  )
}
