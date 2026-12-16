import { describe, it, expect, vi, beforeEach } from "vitest"
import { queryChain, type ChainCall } from "@/lib/testing/query-chain"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn(), getCurrentUser: vi.fn() }))

// Admin client: per-table results, with every call recorded per table.
const results: Record<string, unknown> = {}
const seen: Record<string, ChainCall[]> = {}
const listUsers = vi.fn()
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      const chain = queryChain(results[table] ?? { data: null, error: null })
      seen[table] = [...(seen[table] ?? []), ...[]]
      const calls = chain.calls
      seen[table] = calls
      return chain.q
    }),
    auth: { admin: { listUsers } },
  })),
}))

import { getMembers, setMemberLines } from "./actions"
import { isAdmin, getCurrentUser } from "@/lib/auth"

describe("setMemberLines", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const k of Object.keys(seen)) delete seen[k]
    vi.mocked(isAdmin).mockResolvedValue(true)
    vi.mocked(getCurrentUser).mockResolvedValue({ sub: "admin-1" } as never)
    results.profiles = { data: { role: "agent" }, error: null }
    results.phone_numbers = { data: [{ id: "L1" }, { id: "L2" }], error: null }
    results.line_restrictions = { error: null }
  })

  it("refuses a non-admin and writes nothing", async () => {
    vi.mocked(isAdmin).mockResolvedValue(false)
    const res = await setMemberLines("u2", ["L1"])
    expect(res.error).toBeTruthy()
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("removes the restriction when set to All lines", async () => {
    expect(await setMemberLines("u2", null)).toEqual({})
    expect(seen.line_restrictions).toContainEqual(["delete"])
    expect(seen.line_restrictions).toContainEqual(["eq", "user_id", "u2"])
  })

  it("saves the chosen lines for an agent, recording who set them", async () => {
    expect(await setMemberLines("u2", ["L1"])).toEqual({})
    const upsert = seen.line_restrictions.find(([m]) => m === "upsert")!
    expect(upsert[1]).toMatchObject({
      user_id: "u2",
      phone_number_ids: ["L1"],
      updated_by: "admin-1",
    })
    expect(upsert[2]).toEqual({ onConflict: "user_id" })
  })

  it("refuses to restrict an admin and writes nothing", async () => {
    results.profiles = { data: { role: "admin" }, error: null }
    const res = await setMemberLines("u2", ["L1"])
    expect(res.error).toBeTruthy()
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("refuses an empty selection and writes nothing", async () => {
    const res = await setMemberLines("u2", [])
    expect(res.error).toBeTruthy()
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("refuses a line that does not exist", async () => {
    const res = await setMemberLines("u2", ["nope"])
    expect(res.error).toBeTruthy()
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("reports a failed save instead of claiming success", async () => {
    results.line_restrictions = { error: { message: "boom" } }
    expect((await setMemberLines("u2", ["L1"])).error).toBeTruthy()
  })
})

describe("getMembers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(isAdmin).mockResolvedValue(true)
    listUsers.mockResolvedValue({
      data: {
        users: [
          { id: "u-agent", email: "sam@x.co", last_sign_in_at: "2026-12-01T00:00:00Z" },
          { id: "u-admin", email: "jane@x.co", last_sign_in_at: "2026-12-01T00:00:00Z" },
          { id: "u-new", email: "tlp@x.co", last_sign_in_at: null },
        ],
      },
      error: null,
    })
    results.profiles = {
      data: [
        { id: "u-agent", full_name: "Sam Agent", role: "agent" },
        { id: "u-admin", full_name: "Jane Admin", role: "admin" },
        { id: "u-new", full_name: "tlp@x.co", role: "agent" },
      ],
      error: null,
    }
    results.line_restrictions = {
      data: [{ user_id: "u-new", phone_number_ids: ["L1"] }],
      error: null,
    }
  })

  it("returns nothing to a non-admin", async () => {
    vi.mocked(isAdmin).mockResolvedValue(false)
    expect(await getMembers()).toEqual([])
    expect(listUsers).not.toHaveBeenCalled()
  })

  it("lists admins first, with each member's lines and pending state", async () => {
    const members = await getMembers()
    expect(members.map((m) => m.id)).toEqual(["u-admin", "u-agent", "u-new"])
    expect(members[0]).toMatchObject({ role: "admin", lineIds: null, pending: false })
    expect(members[1]).toMatchObject({ fullName: "Sam Agent", lineIds: null, pending: false })
    expect(members[2]).toMatchObject({ email: "tlp@x.co", lineIds: ["L1"], pending: true })
  })
})
