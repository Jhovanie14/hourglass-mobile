import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/auth", () => ({ getRequestUserId: vi.fn() }))

// One voicemail row, one stored object, one calls flag — the three things a
// delete has to clean up, each behind its own mock so a test can fail one.
const maybeSingle = vi.fn()
const deleteEq = vi.fn()
const updateEq = vi.fn()
const update = vi.fn(() => ({ eq: updateEq }))
const remove = vi.fn()
const from = vi.fn((table: string) => {
  if (table === "calls") return { update }
  return {
    select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) })),
    delete: vi.fn(() => ({ eq: deleteEq })),
  }
})
vi.mock("@/lib/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from,
    storage: { from: vi.fn(() => ({ remove })) },
  })),
}))

import { DELETE } from "./route"
import { getRequestUserId } from "@/lib/auth"

const params = Promise.resolve({ id: "vm-1" })
const request = () =>
  new Request("http://test/api/voicemails/vm-1", { method: "DELETE" })

describe("DELETE /api/voicemails/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRequestUserId).mockResolvedValue("user-1")
    maybeSingle.mockResolvedValue({
      data: { id: "vm-1", call_id: "call-1", storage_path: "call-1.mp3" },
    })
    remove.mockResolvedValue({ data: [{ name: "call-1.mp3" }], error: null })
    deleteEq.mockResolvedValue({ error: null })
    updateEq.mockResolvedValue({ error: null })
  })

  it("401s when the request carries no usable credentials", async () => {
    vi.mocked(getRequestUserId).mockResolvedValue(null)
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(401)
    expect(deleteEq).not.toHaveBeenCalled()
  })

  it("404s when the voicemail row is missing", async () => {
    maybeSingle.mockResolvedValue({ data: null })
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(404)
  })

  it("removes the stored audio, the row, and the call's voicemail flag", async () => {
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(200)
    expect(remove).toHaveBeenCalledWith(["call-1.mp3"])
    expect(deleteEq).toHaveBeenCalledWith("id", "vm-1")
    expect(update).toHaveBeenCalledWith({ has_voicemail: false })
    expect(updateEq).toHaveBeenCalledWith("id", "call-1")
  })

  it("skips storage for an old row that only has the Telnyx URL", async () => {
    maybeSingle.mockResolvedValue({
      data: { id: "vm-1", call_id: "call-1", storage_path: null },
    })
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(200)
    expect(remove).not.toHaveBeenCalled()
    expect(deleteEq).toHaveBeenCalledWith("id", "vm-1")
  })

  it("keeps the row when the stored audio could not be removed", async () => {
    // Otherwise the row vanishes and the object is orphaned in the bucket
    // with nothing left pointing at it. A 500 lets the agent simply retry.
    remove.mockResolvedValue({ data: null, error: { message: "boom" } })
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(500)
    expect(deleteEq).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it("500s when the row delete itself fails", async () => {
    deleteEq.mockResolvedValue({ error: { message: "rls" } })
    const res = await DELETE(request(), { params })
    expect(res.status).toBe(500)
    expect(update).not.toHaveBeenCalled()
  })
})
