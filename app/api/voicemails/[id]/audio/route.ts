import { getRequestUserId } from "@/lib/auth"
import { createAdminClient } from "@/lib/admin"
import { getAllowedLineIds, isLineAllowed, parentCallLineId } from "@/lib/line-access"

export const runtime = "nodejs"

// The browser <audio> tag buffers immediately, so 60s is plenty. The mobile
// app needs longer: an agent can pause a voicemail, take a call, and scrub
// back minutes later, which re-requests the URL.
const BROWSER_TTL_SECONDS = 60
const MOBILE_TTL_SECONDS = 600

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // getRequestUserId, not getCurrentUser: the latter only reads the cookie
  // session, so every request from the mobile app — which authenticates with
  // an Authorization: Bearer header and sends no cookies — would 401.
  const userId = await getRequestUserId(req)
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 })

  // The mobile app can't follow the redirect: native players forward the
  // Authorization header to the redirect target, and Supabase Storage would
  // evaluate that JWT against a bucket agents have no policy for. It asks for
  // the signed URL as JSON and plays it directly instead.
  const wantsJson = new URL(req.url).searchParams.get("format") === "json"

  const { id } = await params
  const supabase = createAdminClient()
  const { data: vm } = await supabase
    .from("voicemails")
    .select("storage_path, recording_url, calls(phone_number_id)")
    .eq("id", id)
    .maybeSingle()
  if (!vm) return Response.json({ error: "Not found" }, { status: 404 })

  // The admin client bypasses RLS, so the member's line restriction is checked
  // by hand against the call this voicemail belongs to. Another line's
  // voicemail answers exactly like a missing one.
  try {
    const allowed = await getAllowedLineIds(supabase, userId)
    if (!isLineAllowed(allowed, parentCallLineId(vm.calls))) {
      return Response.json({ error: "Not found" }, { status: 404 })
    }
  } catch (err) {
    console.error("⚠️ voicemail audio: line restriction lookup failed:", err)
    return Response.json({ error: "Could not load recording" }, { status: 500 })
  }

  // Old rows / upload fallback: the Telnyx URL, which does not expire.
  if (!vm.storage_path) {
    if (!vm.recording_url) return Response.json({ error: "No recording" }, { status: 404 })
    return wantsJson
      ? Response.json({ url: vm.recording_url, expiresAt: null })
      : Response.redirect(vm.recording_url, 307)
  }

  const ttl = wantsJson ? MOBILE_TTL_SECONDS : BROWSER_TTL_SECONDS
  const { data: signed, error } = await supabase.storage
    .from("voicemails")
    .createSignedUrl(vm.storage_path, ttl)
  if (error || !signed) {
    return Response.json({ error: "Could not sign URL" }, { status: 500 })
  }

  return wantsJson
    ? Response.json({
        url: signed.signedUrl,
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      })
    : Response.redirect(signed.signedUrl, 307)
}
