"use client"

import { useEffect, useMemo, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, useWatch } from "react-hook-form"
import * as z from "zod"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { SearchableSelect } from "@/components/ui/searchable-select"
import { toast } from "@/lib/toast"
import { ACTIVE_PROVIDER_INFO, getProviderInfo } from "@/lib/channels/providers/info"

// Connecting one customer property from the Osta console. What is asked for depends on the channel
// manager: one that runs on Uppsolut's own account needs only the hotel picked from that account;
// any other needs its own credentials (ProviderInfo.setupFields) and the hotel's id typed in.

export type PropertyOption = { id: string; name: string; code: string; enterpriseId: string; enterpriseName: string }
type Hotel = { id: string; name: string; currency: string | null; sandbox: boolean; connectedTo: string | null }

const schema = z
  .object({
    propertyId: z.string().min(1, "Pick the customer property"),
    provider: z.string().min(1, "Choose the channel manager"),
    externalPropertyId: z.string().trim(),
    name: z.string().trim().min(1, "Give this connection a name").max(60, "Keep the name under 60 characters"),
    setup: z.record(z.string(), z.string()),
  })
  .superRefine((v, ctx) => {
    if (!v.provider) return
    const info = getProviderInfo(v.provider)
    if (!v.externalPropertyId) {
      ctx.addIssue({ code: "custom", path: ["externalPropertyId"], message: info.platformAccountOnly ? `Pick the hotel in ${info.displayName}` : `Enter the property's id in ${info.displayName}` })
    } else if (info.propertyIdPattern && !info.propertyIdPattern.regex.test(v.externalPropertyId)) {
      ctx.addIssue({ code: "custom", path: ["externalPropertyId"], message: info.propertyIdPattern.message })
    }
    if (info.platformAccountOnly) return
    for (const f of info.setupFields) {
      if (!v.setup[f.key]?.trim()) ctx.addIssue({ code: "custom", path: ["setup", f.key], message: f.requiredMessage })
    }
  })
type Values = z.infer<typeof schema>

const EMPTY: Values = {
  propertyId: "",
  provider: "",
  externalPropertyId: "",
  name: "",
  setup: Object.fromEntries(ACTIVE_PROVIDER_INFO.flatMap((p) => p.setupFields.map((f) => [f.key, ""]))),
}

export function ChannelConnectDialog({
  open,
  onOpenChange,
  properties,
  channelAddons,
  onConnected,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Customer properties not connected yet. */
  properties: PropertyOption[]
  /** `enterpriseId|module` for every channel add-on that is on. */
  channelAddons: string[]
  onConnected: () => Promise<void>
}) {
  const form = useForm<Values>({ resolver: zodResolver(schema), mode: "onChange", defaultValues: EMPTY })
  const [propertyId, providerId] = useWatch({ control: form.control, name: ["propertyId", "provider"] })
  const [hotels, setHotels] = useState<Hotel[] | null>(null)
  const [hotelsError, setHotelsError] = useState<string | null>(null)

  const property = properties.find((p) => p.id === propertyId)
  const info = providerId ? getProviderInfo(providerId) : null
  const offered = useMemo(
    () => ACTIVE_PROVIDER_INFO.filter((p) => !p.addonModule || (property && channelAddons.includes(`${property.enterpriseId}|${p.addonModule}`))),
    [property, channelAddons]
  )

  // Another property's enterprise may not have the channel manager chosen before.
  useEffect(() => {
    if (providerId && !offered.some((p) => p.id === providerId)) form.setValue("provider", "")
    else if (property && !providerId && offered.length === 1) form.setValue("provider", offered[0].id)
  }, [form, offered, property, providerId])

  // An id at one channel manager means nothing at another.
  useEffect(() => {
    form.setValue("externalPropertyId", "")
    setHotels(null)
    setHotelsError(null)
    if (!providerId || !getProviderInfo(providerId).platformAccountOnly) return
    let current = true
    void (async () => {
      const res = await fetch(`/api/osta/channels/accounts/hotels?provider=${providerId}`).catch(() => null)
      const data = await res?.json().catch(() => ({}))
      if (!current) return
      if (res?.ok) setHotels(data.hotels ?? [])
      else setHotelsError(data?.error ?? "Could not read the list of hotels")
    })()
    return () => {
      current = false
    }
  }, [form, providerId])

  const submit = async ({ setup, ...values }: Values) => {
    const fields = info && !info.platformAccountOnly ? Object.fromEntries(info.setupFields.map((f) => [f.key, setup[f.key]])) : {}
    const res = await fetch("/api/osta/channels/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, ...fields }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error ?? "Could not connect")
      return
    }
    toast.success(`Connected "${values.name}"`)
    form.reset(EMPTY)
    onOpenChange(false)
    await onConnected()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset(EMPTY)
        onOpenChange(o)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Connect a customer property</DialogTitle>
          <DialogDescription>
            {!info
              ? "Pick the property first. Only the channel managers in its licence are offered."
              : info.platformAccountOnly
                ? `Runs on Uppsolut's ${info.displayName} account. Add the hotel in the ${info.displayName} partner portal first, then pick it here.`
                : `Use the master ${info.displayName} account, for this property only. ${info.inviteCodeHelp}`}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
            <FormField
              control={form.control}
              name="propertyId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Property</FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value}
                      onChange={(v) => field.onChange(v ?? "")}
                      placeholder="Select property..."
                      options={properties.map((p) => ({ label: `${p.name} (${p.code}) — ${p.enterpriseName}`, value: p.id }))}
                    />
                  </FormControl>
                  <FormDescription>The customer property this connection serves. A property has one connection.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="provider"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Channel manager</FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value}
                      onChange={(v) => field.onChange(v ?? "")}
                      placeholder="Select channel manager..."
                      disabled={!property}
                      options={offered.map((p) => ({ label: p.displayName, value: p.id }))}
                    />
                  </FormControl>
                  {property && offered.length < ACTIVE_PROVIDER_INFO.length && (
                    <FormDescription>
                      {ACTIVE_PROVIDER_INFO.filter((p) => !offered.includes(p)).map((p) => p.displayName).join(", ")} is an add-on that is
                      not on for {property.enterpriseName}.
                    </FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
            {info && (
              <FormField
                control={form.control}
                name="externalPropertyId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{info.platformAccountOnly ? `Hotel in ${info.displayName}` : `${info.displayName} property ID`}</FormLabel>
                    <FormControl>
                      {info.platformAccountOnly ? (
                        <SearchableSelect
                          value={field.value}
                          onChange={(v) => field.onChange(v ?? "")}
                          placeholder={hotels ? "Select hotel..." : hotelsError ? "No list" : "Loading hotels..."}
                          emptyText="No hotel left to connect."
                          disabled={!hotels}
                          options={(hotels ?? [])
                            .filter((h) => !h.connectedTo)
                            .map((h) => ({ label: `${h.name}${h.currency ? ` · ${h.currency}` : ""}${h.sandbox ? " · Sandbox" : ""} (${h.id})`, value: h.id }))}
                        />
                      ) : (
                        <Input placeholder={info.propertyIdExample} autoComplete="off" {...field} />
                      )}
                    </FormControl>
                    {hotelsError ? (
                      <p className="text-sm text-destructive">{hotelsError}</p>
                    ) : (
                      <FormDescription>{info.platformAccountOnly ? "Hotels already connected are not listed." : info.propertyIdHelp}</FormDescription>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            {info && !info.platformAccountOnly &&
              info.setupFields.map((f) => (
                <FormField
                  key={f.key}
                  control={form.control}
                  name={`setup.${f.key}`}
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{f.label}</FormLabel>
                      <FormControl>
                        <Input placeholder={`Paste the ${f.label.toLowerCase()}`} autoComplete="off" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ))}
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Connection name</FormLabel>
                  <FormControl>
                    <Input placeholder={`e.g. ${info?.displayName ?? "Channels"} — Veyo Beach Resort`} {...field} />
                  </FormControl>
                  <FormDescription>Only used to tell connections apart.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? "Connecting..." : "Connect"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
