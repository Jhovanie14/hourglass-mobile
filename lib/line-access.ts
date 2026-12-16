// Per-member line restrictions, for server code that uses the admin client.
//
// The database enforces the same rule for every member-scoped read and write
// (docs/line-restrictions.sql). The admin client bypasses those policies, so
// the paths that use it — ring-all, AI transfer targets, text push, and the
// API routes the extension panel and mobile app call — apply the rule here.
//
// The rule: a member with NO row in line_restrictions is unrestricted. A row
// limits them to exactly its phone_number_ids. An unknown line (null) is
// allowed only for unrestricted members.
//
// Every read throws on error. A failed lookup must never be read as
// "unrestricted".

import type { SupabaseClient } from "@supabase/supabase-js"
import { normalizeLabel } from "@/lib/pricing"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = SupabaseClient<any, any, any>

export type RestrictionRow = { user_id: string; phone_number_ids: string[] }

/** The lines a member may use. `null` means unrestricted. */
export type AllowedLines = string[] | null

export function isLineAllowed(
  allowed: AllowedLines,
  lineId: string | null | undefined
): boolean {
  if (allowed === null) return true
  if (!lineId) return false
  return allowed.includes(lineId)
}

/**
 * The line of a row's joined parent call. Supabase returns a to-one join as an
 * object or a one-element array depending on how it infers the relationship,
 * so both are read. Null when the call is missing.
 */
export function parentCallLineId(calls: unknown): string | null {
  const call = Array.isArray(calls) ? calls[0] : calls
  const id = (call as { phone_number_id?: unknown } | null | undefined)?.phone_number_id
  return typeof id === "string" ? id : null
}

/** Restricted members whose list does not include the line. */
export function blockedUserIds(rows: RestrictionRow[], lineId: string | null): Set<string> {
  return new Set(
    rows.filter((r) => !isLineAllowed(r.phone_number_ids, lineId)).map((r) => r.user_id)
  )
}

export async function getAllowedLineIds(admin: Db, userId: string): Promise<AllowedLines> {
  const { data, error } = await admin
    .from("line_restrictions")
    .select("phone_number_ids")
    .eq("user_id", userId)
    .maybeSingle()
  if (error) throw error
  return data ? ((data as { phone_number_ids: string[] }).phone_number_ids ?? []) : null
}

/**
 * Everyone who must NOT be reached for this line. Reads the whole table: it
 * holds one row per restricted member, so it stays tiny.
 */
export async function getUsersBlockedFromLine(
  admin: Db,
  lineId: string | null
): Promise<Set<string>> {
  const { data, error } = await admin
    .from("line_restrictions")
    .select("user_id, phone_number_ids")
  if (error) throw error
  return blockedUserIds((data ?? []) as RestrictionRow[], lineId)
}

/**
 * The active line a brand label names, or null when it names none or more
 * than one. Null is the safe answer: callers treat an unknown line as
 * "unrestricted members only".
 */
export async function resolveLineIdForLabel(
  admin: Db,
  label: string | null
): Promise<string | null> {
  if (!label || !label.trim()) return null
  const { data, error } = await admin
    .from("phone_numbers")
    .select("id, label")
    .eq("is_active", true)
  if (error) throw error
  const wanted = normalizeLabel(label)
  const matches = ((data ?? []) as { id: string; label: string }[]).filter(
    (r) => normalizeLabel(r.label ?? "") === wanted
  )
  return matches.length === 1 ? matches[0].id : null
}

/**
 * What the Members screen offers for a member's lines.
 *  - "editable": anyone who is not an admin.
 *  - "locked":   an admin with no restriction — admins always have every line.
 *  - "stale":    an admin who still has a restriction row, left over from
 *                before they were promoted (roles are changed in the Supabase
 *                dashboard). The row still filters their calls, so the screen
 *                must show it and let it be cleared.
 */
export function lineEditState(
  role: string | null,
  lineIds: string[] | null
): "editable" | "locked" | "stale" {
  if (role !== "admin") return "editable"
  return lineIds === null ? "locked" : "stale"
}

/** Checks an admin's choice before it is saved. `lineIds: null` = All lines. */
export function validateRestriction(input: {
  targetRole: string | null
  lineIds: string[] | null
  knownLineIds: string[]
}): { ok: true } | { ok: false; error: string } {
  const { targetRole, lineIds, knownLineIds } = input
  if (lineIds === null) return { ok: true }
  if (targetRole === "admin") {
    return { ok: false, error: "Admins always have access to every line." }
  }
  if (lineIds.length === 0) {
    return { ok: false, error: "Choose at least one line." }
  }
  if (lineIds.some((id) => !knownLineIds.includes(id))) {
    return { ok: false, error: "One of the selected lines no longer exists." }
  }
  return { ok: true }
}
