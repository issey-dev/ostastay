"use client"

import { StarToggle } from "@/components/ui/gold-star"
import { useEffect, useState } from "react"
import { useConfirm } from "@/components/providers/confirm-provider"
import { toast } from "@/lib/toast"
import { NationalitySelect } from "@/components/ui/nationality-select"
import { Plus, Trash2 } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { FixedListSelect } from "@/components/ui/fixed-list-select"
import { ID_TYPES, idTypeLabel } from "@/lib/guest-lists"
import { DatePicker } from "@/components/ui/date-picker"
import { ErrorState } from "@/components/ui/error-state"
import { CountryFlag } from "@/components/ui/country-flag"
import { useSystemCodeLabels } from "@/hooks/use-system-code-labels"
import { cn } from "@/lib/utils"

type ProfileDocument = {
  id: string
  documentType: string
  documentNumber: string
  issuingCountry: string | null
  expiryDate: string | null
  isPrimary: boolean
}

const emptyForm = { documentType: "", documentNumber: "", issuingCountry: "", expiryDate: "" }

// Multiple per profile, one may be marked primary — see
// .agents/docs/PROFILES_REDESIGN_PLAN.md "Identification". Upgraded off the old
// destructive single-document replace-all onto real per-row CRUD.
export function IdentificationManager({
  upid,
  onChange,
}: {
  upid: string
  onChange?: () => void
}) {
  const confirm = useConfirm()
  const [rows, setRows] = useState<ProfileDocument[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { country } = useSystemCodeLabels()

  const fetchRows = () => {
    setLoading(true)
    setLoadError(false)
    fetch(`/api/profiles/${upid}/documents`)
      .then((r) => {
        if (!r.ok) throw new Error()
        return r.json()
      })
      .then((data) => {
        if (!Array.isArray(data)) return
        setRows(data)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }

  useEffect(() => { fetchRows() }, [upid]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = async () => {
    setError(null)
    if (!form.documentType || !form.documentNumber.trim()) {
      setError("Document type and number are required")
      return
    }
    setSaving(true)
    try {
      const res = await fetch(`/api/profiles/${upid}/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, isPrimary: rows.length === 0 }),
      })
      if (res.ok) {
        setForm(emptyForm)
        setAdding(false)
        fetchRows()
        onChange?.()
      } else {
        const body = await res.json().catch(() => null)
        setError(body?.error || "Failed to add")
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSetPrimary = async (id: string) => {
    await fetch(`/api/profiles/${upid}/documents/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPrimary: true }),
    })
    fetchRows()
  }

  const handleDelete = async (id: string) => {
    if (!(await confirm({ title: "Delete this ID document?", description: "This cannot be undone.", confirmLabel: "Delete", destructive: true }))) return
    const res = await fetch(`/api/profiles/${upid}/documents/${id}`, { method: "DELETE" }).catch(() => null)
    if (!res?.ok) toast.error("Couldn't delete it. Try again.")
    fetchRows()
    onChange?.()
  }

  return (
    <div className="space-y-3">
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : loadError ? (
        <ErrorState title="Couldn't load identification documents" onRetry={fetchRows} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground italic">No identification documents on file yet.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2 rounded-md border px-3 py-2">
              <Badge variant="outline" className="shrink-0">{idTypeLabel(r.documentType) ?? r.documentType}</Badge>
              <span className="flex-1 text-sm truncate">
                {r.documentNumber}
                {r.issuingCountry && (
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    {" "}· <CountryFlag value={r.issuingCountry} /> {country(r.issuingCountry)}
                  </span>
                )}
                {r.expiryDate && <span className="text-muted-foreground"> · exp. {new Date(r.expiryDate).toLocaleDateString()}</span>}
              </span>
              <button
                type="button"
                title={r.isPrimary ? "Primary" : "Set as primary"}
                onClick={() => !r.isPrimary && handleSetPrimary(r.id)}
                className={cn("shrink-0 pointer-coarse:grid pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:place-items-center", r.isPrimary ? "text-warning" : "text-muted-foreground hover:text-foreground")}
              >
                <StarToggle active={r.isPrimary} className="h-4 w-4" />
              </button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-destructive" onClick={() => handleDelete(r.id)} aria-label="Delete identification">
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      {adding ? (
        <div className="space-y-3 rounded-md border p-3 bg-muted/30">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label className="text-xs">Document type</Label>
              <FixedListSelect options={ID_TYPES} value={form.documentType} onValueChange={(v) => setForm((p) => ({ ...p, documentType: v }))} placeholder="Select type" />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs">Document number</Label>
              <Input placeholder="e.g. AB123456" value={form.documentNumber} onChange={(e) => setForm((p) => ({ ...p, documentNumber: e.target.value }))} />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label className="text-xs">Issued country</Label>
              <NationalitySelect mode="country" value={form.issuingCountry} onValueChange={(v) => setForm((p) => ({ ...p, issuingCountry: v }))} />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs">Expiry date</Label>
              <DatePicker value={form.expiryDate} onChange={(v) => setForm((p) => ({ ...p, expiryDate: v }))} />
            </div>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => { setAdding(false); setForm(emptyForm); setError(null) }}>Cancel</Button>
            <Button type="button" size="sm" onClick={handleAdd} disabled={saving}>{saving ? "Saving..." : "Add document"}</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4 mr-1" /> Add document
        </Button>
      )}
    </div>
  )
}
