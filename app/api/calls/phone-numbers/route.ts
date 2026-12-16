import { getRequestUserId } from "@/lib/auth"
import { createAdminClient } from "@/lib/admin"
import { getAllowedLineIds, type AllowedLines } from "@/lib/line-access"

export const runtime = "nodejs"

// Returns the active phone numbers (caller-ID options) for an authenticated
// caller. Reads with the admin client so it works regardless of row-level
// security — the panel runs client-side and cannot rely on RLS-scoped reads.
//
// Because the admin client bypasses RLS, the member's line restriction is
// applied here by hand: a restricted member only ever receives their own
// lines, so no client can offer them another line as caller ID.
export async function GET(req: Request) {
  const userId = await getRequestUserId(req)
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const supabase = createAdminClient()

  let allowed: AllowedLines
  try {
    allowed = await getAllowedLineIds(supabase, userId)
  } catch (err) {
    console.error("⚠️ phone-numbers: line restriction lookup failed:", err)
    return Response.json({ error: "Could not load phone numbers" }, { status: 500 })
  }

  let query = supabase
    .from("phone_numbers")
    .select("id, label, phone_number, color")
    .eq("is_active", true)
  if (allowed !== null) query = query.in("id", allowed)

  const { data, error } = await query.order("created_at", { ascending: true })

  if (error) {
    return Response.json({ error: error.message }, { status: 500 })
  }

  return Response.json({ phoneNumbers: data ?? [] })
}
