"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { ClipboardList, KeyRound } from "@/components/icons"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ErrorState } from "@/components/ui/error-state"
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { toast } from "@/lib/toast"
import { getProviderInfo } from "@/lib/channels/providers/info"

// Uppsolut's own account at each channel manager whose customers never hold a key. The key and the
// signing secret are write-only: they can be replaced here, never read back.

type Account = { provider: string; configured: boolean; hasWebhookSecret: boolean; connectionCount: number }
type Editing = { provider: string; what: "key" | "secret" }

export function ChannelAccountsCard({ canManage }: { canManage: boolean }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)

  const load = useCallback(async () => {
    const res = await fetch("/api/osta/channels/accounts").catch(() => null)
    setFailed(!res?.ok)
    if (res?.ok) setAccounts((await res.json()).accounts ?? [])
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  if (failed) return <ErrorState onRetry={() => void load()} />

  return (
    <>
      {accounts.map((a) => {
        const info = getProviderInfo(a.provider)
        const path = `/api/channels/webhook/p/${a.provider}`
        return (
          <Card key={a.provider}>
            <CardHeader>
              <div className="flex items-start justify-between gap-4 max-sm:flex-col">
                <div className="min-w-0">
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    Uppsolut&rsquo;s {info.displayName} account
                    {a.configured ? <Badge variant="default">Key saved</Badge> : <Badge variant="secondary">Not set up</Badge>}
                    {a.configured && (a.hasWebhookSecret ? <Badge variant="secondary">Webhook secret saved</Badge> : <Badge variant="destructive">No webhook secret</Badge>)}
                  </CardTitle>
                  <CardDescription>
                    {a.connectionCount === 0 ? "No property uses it yet." : `${a.connectionCount} ${a.connectionCount === 1 ? "property uses" : "properties use"} it.`}{" "}
                    Every customer on {info.displayName} runs on this account.
                  </CardDescription>
                </div>
                {canManage && (
                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => setEditing({ provider: a.provider, what: "key" })}>
                      <KeyRound className="mr-2 h-4 w-4" />
                      {a.configured ? "Replace key" : "Add key"}
                    </Button>
                    {a.configured && (
                      <Button variant="outline" size="sm" onClick={() => setEditing({ provider: a.provider, what: "secret" })}>
                        <KeyRound className="mr-2 h-4 w-4" />
                        {a.hasWebhookSecret ? "Replace webhook secret" : "Add webhook secret"}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </CardHeader>
            {a.configured && (
              <CardContent className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Webhook address for bookings. Copy it and {info.webhookHelp}. Then save the signing secret it shows you here. Without
                  it, bookings arrive only with the scheduled check.
                </p>
                <div className="flex items-center gap-2 rounded-md border border-border bg-muted p-2">
                  <code className="min-w-0 flex-1 break-all text-xs">{path}</code>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      await navigator.clipboard.writeText(`${window.location.origin}${path}`)
                      toast.success("Webhook address copied")
                    }}
                  >
                    <ClipboardList className="mr-2 h-4 w-4" />
                    Copy address
                  </Button>
                </div>
              </CardContent>
            )}
          </Card>
        )
      })}
      {editing && (
        <SecretDialog
          key={`${editing.provider}-${editing.what}`}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setAccounts(next)
            setEditing(null)
          }}
        />
      )}
    </>
  )
}

function SecretDialog({ editing, onClose, onSaved }: { editing: Editing; onClose: () => void; onSaved: (accounts: Account[]) => void }) {
  const info = getProviderInfo(editing.provider)
  const fields = useMemo(
    () => (editing.what === "key" ? info.setupFields : [{ key: "webhookSecret", label: "Webhook signing secret", requiredMessage: "Paste the signing secret" }]),
    [editing.what, info]
  )
  const schema = useMemo(
    () =>
      z.object(
        Object.fromEntries(
          fields.map((f) => {
            const base = z.string().trim().min(1, f.requiredMessage)
            const format = f.key === "webhookSecret" ? info.webhookSecretPattern : undefined
            return [f.key, format ? base.regex(format.regex, format.message) : base]
          })
        )
      ),
    [fields, info]
  )
  const form = useForm<Record<string, string>>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: Object.fromEntries(fields.map((f) => [f.key, ""])),
  })

  const submit = async (values: Record<string, string>) => {
    const res = await fetch("/api/osta/channels/accounts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: editing.provider, ...values }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not save")
      return
    }
    toast.success("Saved")
    onSaved(data.accounts ?? [])
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing.what === "key" ? `${info.displayName} key` : `${info.displayName} webhook secret`}</DialogTitle>
          <DialogDescription>
            {editing.what === "key" ? `${info.inviteCodeHelp} It is checked before it is saved.` : `Shown by ${info.displayName} when the webhook endpoint is made.`} Stored
            encrypted and never shown again.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
            {fields.map((f) => (
              <FormField
                key={f.key}
                control={form.control}
                name={f.key}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{f.label}</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="off" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ))}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? "Checking..." : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
