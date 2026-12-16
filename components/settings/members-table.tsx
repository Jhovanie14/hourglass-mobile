"use client"

import { useState } from "react"
import { Loader2, Pencil, Users } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { lineEditState } from "@/lib/line-access"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  setMemberLines,
  type Member,
} from "@/app/dashboard/settings/members/actions"
import {
  LineAccessFields,
  type LineMode,
  type LineOption,
} from "./line-access-fields"

function memberName(m: Member): string {
  return m.fullName || m.email || "Unknown member"
}

function LinesCell({ member, lines }: { member: Member; lines: LineOption[] }) {
  if (member.lineIds === null) {
    return <span className="text-sm text-muted-foreground">All lines</span>
  }
  const byId = new Map(lines.map((l) => [l.id, l]))
  const known = member.lineIds.flatMap((id) => byId.get(id) ?? [])
  if (known.length === 0) {
    // Their only line was deleted: they currently see nothing.
    return (
      <span className="text-sm text-amber-600 dark:text-amber-400">
        No line (line removed)
      </span>
    )
  }
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {known.map((line) => (
        <span
          key={line.id}
          className="inline-flex items-center gap-1.5 text-sm text-foreground"
        >
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: line.color }}
          />
          {line.label}
        </span>
      ))}
    </div>
  )
}

function EditMemberLinesDialog({
  member,
  lines,
  onClose,
}: {
  member: Member | null
  lines: LineOption[]
  onClose: () => void
}) {
  return (
    <Dialog open={member !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {/* Keyed by member so the form starts from that member's saved choice
            each time the dialog opens, without syncing state in an effect. */}
        {member && (
          <EditMemberLinesForm
            key={member.id}
            member={member}
            lines={lines}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function EditMemberLinesForm({
  member,
  lines,
  onClose,
}: {
  member: Member
  lines: LineOption[]
  onClose: () => void
}) {
  const [mode, setMode] = useState<LineMode>(
    member.lineIds === null ? "all" : "only"
  )
  // Drop ids of lines that no longer exist so they cannot block the save.
  const [selected, setSelected] = useState<string[]>(() =>
    (member.lineIds ?? []).filter((id) => lines.some((l) => l.id === id))
  )
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const canSave = !pending && (mode === "all" || selected.length > 0)

  async function handleSave() {
    if (!canSave) return
    setError(null)
    setPending(true)
    const res = await setMemberLines(
      member.id,
      mode === "all" ? null : selected
    )
    setPending(false)
    if (res.error) {
      setError(res.error)
      return
    }
    toast.success("Line access updated")
    onClose()
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Line access</DialogTitle>
        <DialogDescription>
          Choose which phone lines {memberName(member)} can use and see.
        </DialogDescription>
      </DialogHeader>

      <LineAccessFields
        idPrefix="member-lines"
        lines={lines}
        mode={mode}
        selected={selected}
        onModeChange={setMode}
        onSelectedChange={setSelected}
        disabled={pending}
      />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button
          variant="outline"
          onClick={onClose}
          disabled={pending}
          className="cursor-pointer"
        >
          Cancel
        </Button>
        <Button
          onClick={handleSave}
          disabled={!canSave}
          className="cursor-pointer gap-1.5"
        >
          {pending && <Loader2 className="h-4 w-4 animate-spin" />}
          Save
        </Button>
      </DialogFooter>
    </>
  )
}

export function MembersTable({
  members,
  lines,
}: {
  members: Member[]
  lines: LineOption[]
}) {
  const [editing, setEditing] = useState<Member | null>(null)

  if (members.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-border/60 py-20 text-center">
        <Users className="mb-1 h-10 w-10 text-muted-foreground/40" />
        <p className="text-base font-medium text-foreground">No members yet</p>
        <p className="text-sm text-muted-foreground">
          Invite someone to get started
        </p>
      </div>
    )
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-border/60">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Lines</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => {
              // "stale" = an admin who still has a restriction from before
              // they were promoted. It still filters their calls, so it is
              // shown with a warning and stays editable so it can be cleared.
              const editState = lineEditState(m.role, m.lineIds)
              return (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {memberName(m)}
                      </span>
                      {m.pending && (
                        <span className="inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                          Pending invite
                        </span>
                      )}
                    </div>
                    {m.fullName && m.email && m.fullName !== m.email && (
                      <div className="text-xs text-muted-foreground">
                        {m.email}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground capitalize">
                    {m.role ?? "—"}
                  </TableCell>
                  <TableCell>
                    <LinesCell member={m} lines={lines} />
                    {editState === "stale" && (
                      <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                        This admin is still limited to these lines. Edit and
                        choose All lines to remove the limit.
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {editState === "locked" ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="text-xs text-muted-foreground">
                            Always all lines
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          Admins cannot be limited to specific lines
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setEditing(m)}
                            aria-label={`Edit line access for ${memberName(m)}`}
                            className="cursor-pointer"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Edit line access</TooltipContent>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <EditMemberLinesDialog
        member={editing}
        lines={lines}
        onClose={() => setEditing(null)}
      />
    </>
  )
}
