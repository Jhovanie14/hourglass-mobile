import { getRequestUserId } from "@/lib/auth"
import { createAdminClient } from "@/lib/admin"
import { sendMessageWithClient } from "@/lib/messaging"
import { getAllowedLineIds, isLineAllowed } from "@/lib/line-access"

export const runtime = "nodejs"

/**
 * Mobile-app SMS send. Auth: Supabase Bearer token (same pattern as
 * /api/calls/webrtc-token). The send flow — E.164 guard, opt-out suppression,
 * queued→sent status handling — is shared with the dashboard's server action
 * via lib/messaging.ts.
 */
export async function POST(req: Request) {
  const userId = await getRequestUserId(req)
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  let body: {
    conversationId?: string
    phoneNumberId?: string
    to?: string
    body?: string
  }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const { conversationId, phoneNumberId, to, body: text } = body
  if (!conversationId || !phoneNumberId || !to || typeof text !== "string") {
    return Response.json(
      { error: "conversationId, phoneNumberId, to and body are required" },
      { status: 400 }
    )
  }

  // The admin client bypasses RLS, so two things are checked by hand, and
  // either failure answers like a missing conversation:
  //  1. the member may use this line;
  //  2. the conversation really is on this line — otherwise an allowed line in
  //     the body could be used to write into another brand's conversation.
  const admin = createAdminClient()
  try {
    if (!isLineAllowed(await getAllowedLineIds(admin, userId), phoneNumberId)) {
      return Response.json({ error: "Not found" }, { status: 404 })
    }
    const { data: conversation, error: convError } = await admin
      .from("conversations")
      .select("phone_number_id")
      .eq("id", conversationId)
      .maybeSingle()
    if (convError) throw convError
    if (!conversation || conversation.phone_number_id !== phoneNumberId) {
      return Response.json({ error: "Not found" }, { status: 404 })
    }
  } catch (err) {
    console.error("⚠️ send: line check failed:", err)
    return Response.json({ error: "Could not send message" }, { status: 500 })
  }

  const result = await sendMessageWithClient(admin, {
    conversationId,
    phoneNumberId,
    to,
    body: text,
  })

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: 422 })
  }
  return Response.json({ message: result.message })
}
