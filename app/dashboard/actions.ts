"use server"

import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/server"
import { createAdminClient } from "@/lib/admin"
import { validateRestriction } from "@/lib/line-access"

export type ActionState = { error?: string; message?: string } | undefined

export async function logout() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect("/auth/login")
}

export async function changePassword(
  _state: ActionState,
  formData: FormData
): Promise<ActionState> {
  const password = formData.get("password") as string
  const confirm = formData.get("confirm") as string

  if (!password || password.length < 8) {
    return { error: "Password must be at least 8 characters." }
  }

  if (password !== confirm) {
    return { error: "Passwords do not match." }
  }

  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()

  if (!data?.claims) {
    return { error: "You must be signed in." }
  }

  const { error } = await supabase.auth.updateUser({ password })

  if (error) {
    return { error: error.message }
  }

  return { message: "Password updated successfully." }
}

export async function inviteUser(
  _state: ActionState,
  formData: FormData
): Promise<ActionState> {
  const email = (formData.get("email") as string)?.trim()
  const role = formData.get("role") as string

  if (!email) {
    return { error: "Email is required." }
  }

  if (role !== "agent" && role !== "admin") {
    return { error: "Invalid role selected." }
  }

  // 1. Make sure the caller is logged in.
  const supabase = await createClient()
  const { data: claimsData } = await supabase.auth.getClaims()
  const caller = claimsData?.claims

  if (!caller) {
    return { error: "You must be signed in to invite users." }
  }

  // 2. Make sure the caller is an admin (profiles.role === 'admin').
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", caller.sub)
    .single()

  if (profileError || profile?.role !== "admin") {
    return { error: "You do not have permission to invite users." }
  }

  const admin = createAdminClient()

  // 3. Line access. "only" limits the new member to the ticked lines; anything
  // else (including the field being absent) means all lines. Checked BEFORE
  // the invite goes out, so a bad choice never produces an account.
  const restrictLines = formData.get("lineMode") === "only"
  const lineIds = restrictLines
    ? [...new Set(formData.getAll("lines").map(String).filter(Boolean))]
    : null

  if (lineIds !== null) {
    const { data: lines, error: linesError } = await admin
      .from("phone_numbers")
      .select("id")
    if (linesError) {
      return { error: "Could not load phone lines. Try again." }
    }
    const check = validateRestriction({
      targetRole: role,
      lineIds,
      knownLineIds: ((lines ?? []) as { id: string }[]).map((l) => l.id),
    })
    if (!check.ok) return { error: check.error }
  }

  // 4. Send the invite using the admin (secret key) client.
  const origin = (await headers()).get("origin")

  const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${origin}/auth/confirm?next=/auth/set-password`,
    data: { role }, // ← add this line
  })

  if (error) {
    return { error: error.message }
  }

  // 5. Save the restriction now, while the account cannot be used yet. A member
  // with no row sees every line, so if the row cannot be saved the invite is
  // withdrawn rather than leaving an unrestricted account behind.
  if (lineIds !== null) {
    const newUserId = invited?.user?.id
    const { error: restrictionError } = newUserId
      ? await admin.from("line_restrictions").insert({
          user_id: newUserId,
          phone_number_ids: lineIds,
          updated_by: caller.sub as string,
        })
      : { error: new Error("Invite returned no user id") }

    if (restrictionError) {
      console.error("⚠️ Invite: could not save line restriction:", restrictionError)
      if (newUserId) {
        const { error: deleteError } = await admin.auth.admin.deleteUser(newUserId)
        if (deleteError) {
          console.error("⚠️ Invite: could not withdraw the invited user:", deleteError)
          return {
            error: `Could not save line access for ${email}, and could not withdraw the invite. Set their lines under Members before they sign in.`,
          }
        }
      }
      return { error: "Invite cancelled: could not save line access. Try again." }
    }
  }

  return { message: `Invitation sent to ${email}.` }
}
