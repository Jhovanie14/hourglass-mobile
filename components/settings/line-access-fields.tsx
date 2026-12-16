"use client"

import { cn } from "@/lib/utils"

export type LineOption = { id: string; label: string; color: string }
export type LineMode = "all" | "only"

/**
 * "All lines" or "Only these lines" with a checkbox per line. Shared by the
 * Members edit dialog and the invite form, so both describe line access the
 * same way. The inputs carry `name`s (`lineMode`, `lines`) so the invite form
 * can submit them as plain form fields.
 */
export function LineAccessFields({
  lines,
  mode,
  selected,
  onModeChange,
  onSelectedChange,
  idPrefix,
  disabled = false,
}: {
  lines: LineOption[]
  mode: LineMode
  selected: string[]
  onModeChange: (mode: LineMode) => void
  onSelectedChange: (ids: string[]) => void
  idPrefix: string
  disabled?: boolean
}) {
  function toggle(id: string) {
    onSelectedChange(
      selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]
    )
  }

  const radio =
    "h-4 w-4 shrink-0 border-border text-primary accent-primary focus-visible:ring-2 focus-visible:ring-primary/40"

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-1.5 text-sm font-medium text-foreground/80">Phone lines</legend>

      <label htmlFor={`${idPrefix}-all`} className="flex cursor-pointer items-start gap-2.5">
        <input
          id={`${idPrefix}-all`}
          type="radio"
          name="lineMode"
          value="all"
          checked={mode === "all"}
          onChange={() => onModeChange("all")}
          className={cn(radio, "mt-0.5")}
        />
        <span className="text-sm">
          <span className="font-medium text-foreground">All lines</span>
          <span className="block text-muted-foreground">
            Rings for every line and sees every brand.
          </span>
        </span>
      </label>

      <label htmlFor={`${idPrefix}-only`} className="flex cursor-pointer items-start gap-2.5">
        <input
          id={`${idPrefix}-only`}
          type="radio"
          name="lineMode"
          value="only"
          checked={mode === "only"}
          onChange={() => onModeChange("only")}
          className={cn(radio, "mt-0.5")}
        />
        <span className="text-sm">
          <span className="font-medium text-foreground">Only these lines</span>
          <span className="block text-muted-foreground">
            Calls, texts, voicemails and contacts on other lines are hidden.
          </span>
        </span>
      </label>

      {mode === "only" && (
        <div className="ml-6 space-y-2 rounded-lg border border-border/60 p-3">
          {lines.length === 0 && (
            <p className="text-sm text-muted-foreground">No phone lines have been added yet.</p>
          )}
          {lines.map((line) => (
            <label
              key={line.id}
              htmlFor={`${idPrefix}-line-${line.id}`}
              className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground"
            >
              <input
                id={`${idPrefix}-line-${line.id}`}
                type="checkbox"
                name="lines"
                value={line.id}
                checked={selected.includes(line.id)}
                onChange={() => toggle(line.id)}
                className="h-4 w-4 shrink-0 rounded border-border accent-primary focus-visible:ring-2 focus-visible:ring-primary/40"
              />
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: line.color }}
              />
              {line.label}
            </label>
          ))}
          {lines.length > 0 && selected.length === 0 && (
            <p className="text-xs text-muted-foreground">Choose at least one line.</p>
          )}
        </div>
      )}
    </fieldset>
  )
}
