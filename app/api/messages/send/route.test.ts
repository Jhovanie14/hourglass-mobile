import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/auth", () => ({ getRequestUserId: vi.fn() }))
vi.mock("@/lib/messaging", () => ({ sendMessageWithClient: vi.fn() }))
vi.mock("@/lib/line-access", async (orig) => ({
  ...(await orig<typeof import("@/lib/line-access")>()),
  getAllowedLineIds: vi.fn(),
}))

// conversations: select("phone_number_id").eq("id", conversationId).maybeSingle()
const maybeSingle = vi.fn()
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) })),
    })),
  })),
}))

import { POST } from "./route"
import { getRequestUserId } from "@/lib/auth"
import { sendMessageWithClient } from "@/lib/messaging"
import { getAllowedLineIds } from "@/lib/line-access"

const request = (body: unknown) =>
  new Request("http://test/api/messages/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
const BODY = { conversationId: "conv-1", phoneNumberId: "L2", to: "+12105551234", body: "hi" }

describe("POST /api/messages/send", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRequestUserId).mockResolvedValue("user-1")
    vi.mocked(getAllowedLineIds).mockResolvedValue(null)
    maybeSingle.mockResolvedValue({ data: { phone_number_id: "L2" }, error: null })
    vi.mocked(sendMessageWithClient).mockResolvedValue({
      ok: true,
      message: { id: "m1" },
    } as never)
  })

  it("sends for an unrestricted member", async () => {
    const res = await POST(request(BODY))
    expect(res.status).toBe(200)
    expect(sendMessageWithClient).toHaveBeenCalledTimes(1)
  })

  it("sends on a line the member is allowed", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L2"])
    expect((await POST(request(BODY))).status).toBe(200)
  })

  it("404s, sending nothing, on a line the member is not allowed", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L1"])
    const res = await POST(request(BODY))
    expect(res.status).toBe(404)
    expect(sendMessageWithClient).not.toHaveBeenCalled()
  })

  it("404s, sending nothing, when the conversation belongs to another line", async () => {
    // Allowed line in the body, but the conversation is another brand's.
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L2"])
    maybeSingle.mockResolvedValue({ data: { phone_number_id: "L1" }, error: null })
    const res = await POST(request(BODY))
    expect(res.status).toBe(404)
    expect(sendMessageWithClient).not.toHaveBeenCalled()
  })

  it("applies the conversation-line check to unrestricted members too", async () => {
    maybeSingle.mockResolvedValue({ data: { phone_number_id: "L1" }, error: null })
    const res = await POST(request(BODY))
    expect(res.status).toBe(404)
    expect(sendMessageWithClient).not.toHaveBeenCalled()
  })

  it("404s when the conversation does not exist", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect((await POST(request(BODY))).status).toBe(404)
    expect(sendMessageWithClient).not.toHaveBeenCalled()
  })

  it("500s, sending nothing, when the restriction lookup fails", async () => {
    vi.mocked(getAllowedLineIds).mockRejectedValue(new Error("db down"))
    const res = await POST(request(BODY))
    expect(res.status).toBe(500)
    expect(sendMessageWithClient).not.toHaveBeenCalled()
  })
})
