import { describe, it, expect, vi, beforeEach } from "vitest"
import { queryChain, type ChainCall } from "@/lib/testing/query-chain"

vi.mock("@/lib/auth", () => ({ getRequestUserId: vi.fn() }))
vi.mock("@/lib/line-access", async (orig) => ({
  ...(await orig<typeof import("@/lib/line-access")>()),
  getAllowedLineIds: vi.fn(),
}))

let calls: ChainCall[] = []
let rows: unknown[] = []
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn(() => {
      const chain = queryChain({ data: rows, error: null })
      calls = chain.calls
      return chain.q
    }),
  })),
}))

import { GET } from "./route"
import { getRequestUserId } from "@/lib/auth"
import { getAllowedLineIds } from "@/lib/line-access"

const request = () => new Request("http://test/api/calls/phone-numbers")
const LINES = [
  { id: "L1", label: "The Launch Pad", phone_number: "+15550000001", color: "#111" },
  { id: "L2", label: "Bucket Baddie", phone_number: "+15550000002", color: "#222" },
]

describe("GET /api/calls/phone-numbers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    calls = []
    rows = LINES
    vi.mocked(getRequestUserId).mockResolvedValue("user-1")
    vi.mocked(getAllowedLineIds).mockResolvedValue(null)
  })

  it("401s without a signed-in user", async () => {
    vi.mocked(getRequestUserId).mockResolvedValue(null)
    expect((await GET(request())).status).toBe(401)
  })

  it("returns every active line to an unrestricted member, with no line filter", async () => {
    const res = await GET(request())
    expect(await res.json()).toEqual({ phoneNumbers: LINES })
    expect(calls.some(([m]) => m === "in")).toBe(false)
  })

  it("asks only for the lines a restricted member is allowed", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["L1"])
    rows = [LINES[0]]
    const res = await GET(request())
    expect(getAllowedLineIds).toHaveBeenCalledWith(expect.anything(), "user-1")
    expect(calls).toContainEqual(["in", "id", ["L1"]])
    expect(await res.json()).toEqual({ phoneNumbers: [LINES[0]] })
  })

  it("returns an empty list, not an error, when the member's only line is gone", async () => {
    vi.mocked(getAllowedLineIds).mockResolvedValue(["gone"])
    rows = []
    const res = await GET(request())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ phoneNumbers: [] })
  })

  it("500s, never returning every line, when the restriction lookup fails", async () => {
    vi.mocked(getAllowedLineIds).mockRejectedValue(new Error("db down"))
    const res = await GET(request())
    expect(res.status).toBe(500)
    expect((await res.json()).phoneNumbers).toBeUndefined()
  })
})
