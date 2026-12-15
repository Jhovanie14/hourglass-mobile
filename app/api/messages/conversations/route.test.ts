import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/auth", () => ({ getRequestUserId: vi.fn() }))
vi.mock("@/lib/admin", () => ({ createAdminClient: vi.fn(() => ({})) }))
vi.mock("@/lib/messaging", () => ({ getOrCreateConversationWithClient: vi.fn() }))
vi.mock("@/lib/line-access", async (orig) => ({
  ...(await orig<typeof import("@/lib/line-access")>()),
  getAllowedLineIds: vi.fn(),
}))

import { POST } from "./route"
import { getRequestUserId } from "@/lib/auth"
import { getOrCreateConversationWithClient } from "@/lib/messaging"
import { getAllowedLineIds } from "@/lib/line-access"

const request = (body: unknown) =>
  new Request("http://test/api/messages/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
const BODY = { phoneNumberId: "L2", contactNumber: "+12105551234" }

describe("POST /api/messages/conversations", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRequestUserId).mockResolvedValue("user-1")
    vi.mocked(getAllowedLineIds).mockResolvedValue(null)
    vi.mocked(getOrCreateConversationWithClient).mockResolvedValue({
      ok: true,
      conversationId: "conv-1",
    })
  })

  it("creates the conversation for an unrestricted member", async () => {
    const res = await POST(request(BODY))
    expect(await res.json()).toEqual({ conversationId: "conv-1" })
  })

  it("creates the conversation on a line the member is allowed", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L2"])
    expect((await POST(request(BODY))).status).toBe(200)
  })

  it("404s, creating nothing, on a line the member is not allowed", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L1"])
    const res = await POST(request(BODY))
    expect(res.status).toBe(404)
    expect(getOrCreateConversationWithClient).not.toHaveBeenCalled()
  })

  it("500s, creating nothing, when the restriction lookup fails", async () => {
    vi.mocked(getAllowedLineIds).mockRejectedValue(new Error("db down"))
    const res = await POST(request(BODY))
    expect(res.status).toBe(500)
    expect(getOrCreateConversationWithClient).not.toHaveBeenCalled()
  })
})
