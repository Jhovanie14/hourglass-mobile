"use client"

import { useActionState, useEffect, useRef, useState } from "react"
import { inviteUser, type ActionState } from "../actions"
import {
  LineAccessFields,
  type LineMode,
  type LineOption,
} from "@/components/settings/line-access-fields"

export function InviteForm({ lines }: { lines: LineOption[] }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [role, setRole] = useState("agent")
  const [lineMode, setLineMode] = useState<LineMode>("all")
  const [selectedLines, setSelectedLines] = useState<string[]>([])

  // Wraps the server action so the controlled fields go back to their defaults
  // after a successful invite. Done here, not in an effect, so a failed invite
  // keeps the admin's choices on screen.
  const [state, action, pending] = useActionState(
    async (prev: ActionState, formData: FormData) => {
      const result = await inviteUser(prev, formData)
      if (result?.message) {
        setRole("agent")
        setLineMode("all")
        setSelectedLines([])
      }
      return result
    },
    undefined
  )

  // Clear the field after a successful invite.
  useEffect(() => {
    if (state?.message) {
      formRef.current?.reset()
    }
  }, [state?.message])

  // Admins always have every line, so the choice only applies to agents. The
  // server checks this too; this just keeps an impossible choice off the form.
  const showLines = role !== "admin"
  const blocked = showLines && lineMode === "only" && selectedLines.length === 0

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <div>
        <label
          htmlFor="email"
          className="mb-1.5 block text-sm font-medium text-foreground/80"
        >
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="off"
          placeholder="person@company.com"
          className="w-full rounded-lg border border-border/60 bg-background/80 px-3.5 py-2.5 text-sm text-foreground transition-all placeholder:text-muted-foreground focus:border-primary/60 focus:ring-2 focus:ring-primary/40 focus:outline-none"
        />
      </div>
      <div>
        <label
          htmlFor="role"
          className="mb-1.5 block text-sm font-medium text-foreground/80"
        >
          Role
        </label>
        <select
          id="role"
          name="role"
          value={role}
          onChange={(e) => setRole(e.target.value)}
          className="w-full rounded-lg border border-border/60 bg-background/80 px-3.5 py-2.5 text-sm text-foreground transition-all focus:border-primary/60 focus:ring-2 focus:ring-primary/40 focus:outline-none">
          <option value="agent">Agent</option>
          <option value="admin">Admin</option>
        </select>
      </div>

      {showLines && (
        <LineAccessFields
          idPrefix="invite-lines"
          lines={lines}
          mode={lineMode}
          selected={selectedLines}
          onModeChange={setLineMode}
          onSelectedChange={setSelectedLines}
          disabled={pending}
        />
      )}

      {state?.error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-destructive/20 bg-destructive/10 px-3.5 py-3 text-sm text-destructive">
          <svg
            className="mt-0.5 h-4 w-4 shrink-0"
            fill="currentColor"
            viewBox="0 0 20 20"
          >
            <path
              fillRule="evenodd"
              d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
              clipRule="evenodd"
            />
          </svg>
          {state.error}
        </div>
      )}

      {state?.message && (
        <div className="flex items-start gap-2.5 rounded-lg border border-primary/20 bg-primary/10 px-3.5 py-3 text-sm text-primary">
          <svg
            className="mt-0.5 h-4 w-4 shrink-0"
            fill="currentColor"
            viewBox="0 0 20 20"
          >
            <path
              fillRule="evenodd"
              d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
              clipRule="evenodd"
            />
          </svg>
          {state.message}
        </div>
      )}

      <button
        type="submit"
        disabled={pending || blocked}
        className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 active:bg-primary/80 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? "Sending invite…" : "Send invitation"}
      </button>
    </form>
  )
}
