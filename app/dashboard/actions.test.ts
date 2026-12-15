import { describe, it, expect, vi, beforeEach } from "vitest"
import { queryChain, type ChainCall } from "@/lib/testing/query-chain"

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "https://app.test" })),
}))
vi.mock("next/navigation", () => ({ redirect: vi.fn() }))

// Member-scoped client: the caller's claims and their own profile role.
const getClaims = vi.fn()
let callerProfile: unknown = { data: { role: "admin" }, error: null }
vi.mock("@/lib/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getClaims },
    from: vi.fn(() => queryChain(callerProfile).q),
  })),
}))

// Admin client.
const results: Record<string, unknown> = {}
const seen: Record<string, ChainCall[]> = {}
const inviteUserByEmail = vi.fn()
const deleteUser = vi.fn()
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      const chain = queryChain(results[table] ?? { data: null, error: null })
      seen[table] = chain.calls
      return chain.q
    }),
    auth: { admin: { inviteUserByEmail, deleteUser } },
  })),
}))

import { inviteUser } from "./actions"

function form(fields: Record<string, string | string[]>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    for (const item of Array.isArray(v) ? v : [v]) fd.append(k, item)
  }
  return fd
}

describe("inviteUser", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const k of Object.keys(seen)) delete seen[k]
    getClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } })
    callerProfile = { data: { role: "admin" }, error: null }
    results.phone_numbers = { data: [{ id: "L1" }, { id: "L2" }], error: null }
    results.line_restrictions = { error: null }
    inviteUserByEmail.mockResolvedValue({ data: { user: { id: "new-1" } }, error: null })
    deleteUser.mockResolvedValue({ error: null })
  })

  it("invites without a restriction when no line choice is sent, as before", async () => {
    const res = await inviteUser(undefined, form({ email: "a@x.co", role: "agent" }))
    expect(res?.message).toContain("a@x.co")
    expect(inviteUserByEmail).toHaveBeenCalledTimes(1)
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("invites without a restriction when All lines is chosen", async () => {
    const res = await inviteUser(
      undefined,
      form({ email: "a@x.co", role: "agent", lineMode: "all", lines: ["L1"] })
    )
    expect(res?.message).toBeTruthy()
    expect(seen.line_restrictions).toBeUndefined()
  })

  it("saves the restriction for the new user as soon as the invite is sent", async () => {
    const res = await inviteUser(
      undefined,
      form({ email: "tlp@x.co", role: "agent", lineMode: "only", lines: ["L1"] })
    )
    expect(res?.message).toBeTruthy()
    const insert = seen.line_restrictions.find(([m]) => m === "insert")!
    expect(insert[1]).toMatchObject({
      user_id: "new-1",
      phone_number_ids: ["L1"],
      updated_by: "admin-1",
    })
  })

  it("cancels the invite when the restriction cannot be saved", async () => {
    results.line_restrictions = { error: { message: "boom" } }
    const res = await inviteUser(
      undefined,
      form({ email: "tlp@x.co", role: "agent", lineMode: "only", lines: ["L1"] })
    )
    expect(res?.error).toBeTruthy()
    expect(res?.message).toBeUndefined()
    expect(deleteUser).toHaveBeenCalledWith("new-1")
  })

  it("refuses a restricted admin before sending any invite", async () => {
    const res = await inviteUser(
      undefined,
      form({ email: "b@x.co", role: "admin", lineMode: "only", lines: ["L1"] })
    )
    expect(res?.error).toBeTruthy()
    expect(inviteUserByEmail).not.toHaveBeenCalled()
  })

  it("refuses 'only these lines' with nothing ticked before sending any invite", async () => {
    const res = await inviteUser(
      undefined,
      form({ email: "b@x.co", role: "agent", lineMode: "only" })
    )
    expect(res?.error).toBeTruthy()
    expect(inviteUserByEmail).not.toHaveBeenCalled()
  })

  it("still refuses a non-admin caller", async () => {
    callerProfile = { data: { role: "agent" }, error: null }
    const res = await inviteUser(
      undefined,
      form({ email: "b@x.co", role: "agent", lineMode: "only", lines: ["L1"] })
    )
    expect(res?.error).toBeTruthy()
    expect(inviteUserByEmail).not.toHaveBeenCalled()
  })
})
