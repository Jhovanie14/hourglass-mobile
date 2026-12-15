import { describe, it, expect, vi, beforeEach } from "vitest"
import { queryChain, type ChainCall } from "@/lib/testing/query-chain"

// isOptedOut reads sms_opt_outs through the admin client: nobody is opted out.
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn(() => queryChain({ data: null, error: null }).q),
  })),
}))

import { sendMessageWithClient } from "./messaging"

const results: Record<string, unknown> = {}
const seen: Record<string, ChainCall[]> = {}
function makeDb() {
  return {
    from: vi.fn((table: string) => {
      const chain = queryChain(results[table] ?? { data: null, error: null })
      seen[table] = chain.calls
      return chain.q
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any
}

const INPUT = { conversationId: "conv-1", phoneNumberId: "L2", to: "+12105551234", body: "hi" }

describe("sendMessageWithClient — the conversation must be on the sending line", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const k of Object.keys(seen)) delete seen[k]
    delete process.env.TELNYX_API_KEY // message stays queued; no network
    results.conversations = { data: { phone_number_id: "L2" }, error: null }
    results.phone_numbers = { data: { phone_number: "+15550000002" }, error: null }
    results.messages = {
      data: { id: "m1", conversation_id: "conv-1", phone_number_id: "L2", status: "queued" },
      error: null,
    }
  })

  it("saves the message when the conversation is on the sending line", async () => {
    const res = await sendMessageWithClient(makeDb(), INPUT)
    expect(res.ok).toBe(true)
    expect(seen.messages.some(([m]) => m === "insert")).toBe(true)
  })

  it("refuses, saving nothing, when the conversation belongs to another line", async () => {
    // A member limited to L2 must not be able to post into an L1 conversation
    // by pairing their own line with another brand's conversation id.
    results.conversations = { data: { phone_number_id: "L1" }, error: null }
    const res = await sendMessageWithClient(makeDb(), INPUT)
    expect(res).toEqual({ ok: false, error: "Conversation not found." })
    expect(seen.messages).toBeUndefined()
  })

  it("refuses, saving nothing, when the conversation is not visible or does not exist", async () => {
    results.conversations = { data: null, error: null }
    const res = await sendMessageWithClient(makeDb(), INPUT)
    expect(res).toEqual({ ok: false, error: "Conversation not found." })
    expect(seen.messages).toBeUndefined()
  })
})
