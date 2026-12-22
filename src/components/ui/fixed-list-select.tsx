"use client"

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

// A dropdown over one of the fixed guest lists (src/lib/guest-lists.ts: title, gender, ID
// type) — the same look and value/onChange contract as SystemCodeSelect, with no fetch.
export function FixedListSelect({
  options,
  value,
  onValueChange,
  placeholder = "Select...",
  disabled = false,
  id,
}: {
  options: readonly { code: string; label: string }[]
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  id?: string
}) {
  return (
    <Select value={value || ""} onValueChange={(v) => onValueChange((v as string | null) ?? "")} disabled={disabled}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={placeholder}>{value ? options.find((o) => o.code === value)?.label : undefined}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.code} value={o.code}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
