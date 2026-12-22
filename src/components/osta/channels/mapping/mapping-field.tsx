"use client"

import { MappingInput } from "@/components/osta/channels/mapping/mapping-input"
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select"

/** One external id: picked from the channel manager's own list when it has one, typed otherwise. */
export function MappingField({
  value,
  options,
  placeholder,
  disabled,
  onSave,
}: {
  value: string
  /** null: there is no list (or it could not be read), so the id is typed. */
  options: SearchableSelectOption[] | null
  placeholder: string
  disabled?: boolean
  onSave: (value: string) => Promise<boolean>
}) {
  if (!options) return <MappingInput value={value} disabled={disabled} placeholder={placeholder} onSave={onSave} />

  const known = !value || options.some((o) => o.value === value)
  return (
    <SearchableSelect
      value={value}
      disabled={disabled}
      placeholder="Not mapped"
      className="max-w-[320px]"
      options={[
        { label: "Not mapped", value: "" },
        // Deleted on the channel manager's side since it was mapped: say so rather than look unmapped.
        ...(known ? [] : [{ label: `${value} (no longer in the list)`, value }]),
        ...options,
      ]}
      onChange={(v) => {
        if (v !== value) void onSave(v)
      }}
    />
  )
}
