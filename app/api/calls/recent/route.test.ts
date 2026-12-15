import { describe, it, expect, vi, beforeEach } from "vitest"
import { queryChain, type ChainCall } from "@/lib/testing/query-chain"

vi.mock("@/lib/auth", () => ({ getRequestUserId: vi.fn() }))
vi.mock("@/lib/line-access", async (orig) => ({
  ...(await orig<typeof import("@/lib/line-access")>()),
  getAllowedLineIds: vi.fn(),
}))

const seen: Record<string, ChainCall[]> = {}
let callRows: unknown[] = []
let contactRows: unknown[] = []
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      const chain = queryChain({
        data: table === "calls" ? callRows : contactRows,
        error: null,
      })
      seen[table] = chain.calls
      return chain.q
    }),
  })),
}))

import { GET } from "./route"
import { getRequestUserId } from "@/lib/auth"
import { getAllowedLineIds } from "@/lib/line-access"

const request = () => new Request("http://test/api/calls/recent")
const CALL = {
  id: "c1",
  telnyx_call_id: "t1",
  contact_number: "+12105551234",
  direction: "inbound",
  status: "completed",
  started_at: null,
  created_at: "2026-12-01T00:00:00.000Z",
  phone_numbers: { label: "The Launch Pad", phone_number: "+15550000001", color: "#111" },
}

describe("GET /api/calls/recent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const k of Object.keys(seen)) delete seen[k]
    callRows = [CALL]
    contactRows = [
      { contact_number: "+12105551234", name: "Jane", updated_at: "2026-12-01T00:00:00.000Z" },
    ]
    vi.mocked(getRequestUserId).mockResolvedValue("user-1")
    vi.mocked(getAllowedLineIds).mockResolvedValue(null)
  })

  it("401s without a signed-in user", async () => {
    vi.mocked(getRequestUserId).mockResolvedValue(null)
    expect((await GET(request())).status).toBe(401)
  })

  it("returns team-wide calls to an unrestricted member, with no line filter", async () => {
    const body = await (await GET(request())).json()
    expect(body.recentCalls).toHaveLength(1)
    expect(body.recentCalls[0].contact_name).toBe("Jane")
    expect(seen.calls.some(([m]) => m === "in")).toBe(false)
    expect(seen.contacts).not.toContainEqual(["in", "phone_number_id", expect.anything()])
  })

  it("limits a restricted member's calls to their lines", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L1"])
    await GET(request())
    expect(seen.calls).toContainEqual(["in", "phone_number_id", ["L1"]])
  })

  it("only merges contact names saved under the member's lines", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L1"])
    await GET(request())
    expect(seen.contacts).toContainEqual(["in", "phone_number_id", ["L1"]])
  })

  it("returns an empty list, not an error, when the member's only line is gone", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["gone"])
    callRows = []
    const res = await GET(request())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ recentCalls: [] })
  })

  it("500s, never returning team-wide calls, when the restriction lookup fails", async () => {
    vi.mocked(getAllowedLineIds).mockRejectedValue(new Error("db down"))
    const res = await GET(request())
    expect(res.status).toBe(500)
    expect((await res.json()).recentCalls).toBeUndefined()
  })
})
