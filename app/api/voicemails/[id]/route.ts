import { getRequestUserId } from "@/lib/auth"
import { createAdminClient } from "@/lib/admin"
import { getAllowedLineIds, isLineAllowed, parentCallLineId } from "@/lib/line-access"

export const runtime = "nodejs"

/**
 * Permanently delete one voicemail: the audio in the private bucket, the row,
 * and the call's `has_voicemail` flag (the call log entry itself stays).
 *
 * Admin client after an auth check, same as the audio route: agents have no
 * storage policy on the bucket, so an RLS-scoped client could never remove
 * the object. The order matters — audio first, row second — so a failure
 * never leaves an orphaned object with nothing pointing at it.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // getRequestUserId, not getCurrentUser: the mobile app authenticates with a
  // Bearer header and sends no cookies.
  const userId = await getRequestUserId(req)
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 })

  const { id } = await params
  const supabase = createAdminClient()
  const { data: vm } = await supabase
    .from("voicemails")
    .select("id, call_id, storage_path, calls(phone_number_id)")
    .eq("id", id)
    .maybeSingle()
  if (!vm) return Response.json({ error: "Not found" }, { status: 404 })

  // The admin client bypasses RLS, so the member's line restriction is checked
  // by hand against the call this voicemail belongs to, before anything is
  // removed. Another line's voicemail answers exactly like a missing one.
  try {
    const allowed = await getAllowedLineIds(supabase, userId)
    if (!isLineAllowed(allowed, parentCallLineId(vm.calls))) {
      return Response.json({ error: "Not found" }, { status: 404 })
    }
  } catch (err) {
    console.error("⚠️ voicemail delete: line restriction lookup failed:", err)
    return Response.json({ error: "Could not delete the voicemail" }, { status: 500 })
  }

  // Old rows / upload fallback have no stored object — only the Telnyx URL.
  if (vm.storage_path) {
    const { error: rmErr } = await supabase.storage.from("voicemails").remove([vm.storage_path])
    if (rmErr) {
      console.error("⚠️ Failed to remove voicemail audio:", rmErr)
      return Response.json({ error: "Could not remove the recording" }, { status: 500 })
    }
  }

  const { error: delErr } = await supabase.from("voicemails").delete().eq("id", id)
  if (delErr) {
    console.error("⚠️ Failed to delete voicemail row:", delErr)
    return Response.json({ error: delErr.message }, { status: 500 })
  }

  const { error: flagErr } = await supabase
    .from("calls")
    .update({ has_voicemail: false })
    .eq("id", vm.call_id)
  if (flagErr) {
    // The voicemail is gone either way; the stale flag only costs a
    // "No recording found" line in the UI, so report success.
    console.error("⚠️ Failed to clear has_voicemail flag:", flagErr)
  }

  return Response.json({ ok: true })
}
