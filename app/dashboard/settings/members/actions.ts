"use server"

import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/admin"
import { getCurrentUser, isAdmin } from "@/lib/auth"
import { validateRestriction } from "@/lib/line-access"

const PATH = "/dashboard/settings/members"

export type Member = {
  id: string
  email: string | null
  fullName: string | null
  /** null until a profile row exists. */
  role: string | null
  /** Invited, but has never signed in. */
  pending: boolean
  /** The lines this member is limited to. null = all lines. */
  lineIds: string[] | null
}

/**
 * Everyone with an account, including people who were invited and have not
 * signed in yet — those are exactly the ones an admin needs to see are already
 * restricted. Admin-only; uses the admin client because line_restrictions and
 * the auth user list are not readable through a member's session.
 */
export async function getMembers(): Promise<Member[]> {
  if (!(await isAdmin())) return []

  const admin = createAdminClient()
  const [usersRes, profilesRes, restrictionsRes] = await Promise.all([
    admin.auth.admin.listUsers({ perPage: 1000 }),
    admin.from("profiles").select("id, full_name, role"),
    admin.from("line_restrictions").select("user_id, phone_number_ids"),
  ])
  if (usersRes.error) throw usersRes.error
  if (profilesRes.error) throw profilesRes.error
  if (restrictionsRes.error) throw restrictionsRes.error

  const profiles = new Map(
    ((profilesRes.data ?? []) as { id: string; full_name: string | null; role: string | null }[]).map(
      (p) => [p.id, p]
    )
  )
  const restrictions = new Map(
    ((restrictionsRes.data ?? []) as { user_id: string; phone_number_ids: string[] }[]).map(
      (r) => [r.user_id, r.phone_number_ids]
    )
  )

  const members: Member[] = usersRes.data.users.map((u) => {
    const profile = profiles.get(u.id)
    return {
      id: u.id,
      email: u.email ?? null,
      fullName: profile?.full_name ?? null,
      role: profile?.role ?? null,
      pending: !u.last_sign_in_at,
      lineIds: restrictions.get(u.id) ?? null,
    }
  })

  const label = (m: Member) => (m.fullName || m.email || "").toLowerCase()
  return members.sort((a, b) => {
    const adminFirst = Number(b.role === "admin") - Number(a.role === "admin")
    return adminFirst || label(a).localeCompare(label(b))
  })
}

/**
 * Set which lines a member may use. `lineIds: null` means all lines and
 * removes the restriction. Writes with the admin client after an admin check:
 * line_restrictions has no write policy, so a member can never change their
 * own row.
 */
export async function setMemberLines(
  userId: string,
  lineIds: string[] | null
): Promise<{ error?: string }> {
  if (!(await isAdmin())) {
    return { error: "You do not have permission to do this." }
  }
  if (!userId) return { error: "Member not found." }

  const admin = createAdminClient()

  const [{ data: profile, error: profileError }, { data: lines, error: linesError }] =
    await Promise.all([
      admin.from("profiles").select("role").eq("id", userId).maybeSingle(),
      admin.from("phone_numbers").select("id"),
    ])
  if (profileError || linesError) {
    return { error: "Could not load this member. Try again." }
  }

  const check = validateRestriction({
    targetRole: (profile as { role: string | null } | null)?.role ?? null,
    lineIds,
    knownLineIds: ((lines ?? []) as { id: string }[]).map((l) => l.id),
  })
  if (!check.ok) return { error: check.error }

  if (lineIds === null) {
    const { error } = await admin.from("line_restrictions").delete().eq("user_id", userId)
    if (error) return { error: "Could not save. Try again." }
  } else {
    const caller = await getCurrentUser()
    const { error } = await admin.from("line_restrictions").upsert(
      {
        user_id: userId,
        phone_number_ids: [...new Set(lineIds)],
        updated_by: (caller?.sub as string | undefined) ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    )
    if (error) return { error: "Could not save. Try again." }
  }

  revalidatePath(PATH)
  return {}
}
