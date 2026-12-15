import { describe, it, expect, vi, beforeEach } from "vitest"

const { sendEachForMulticast } = vi.hoisted(() => ({ sendEachForMulticast: vi.fn() }))
vi.mock("firebase-admin/app", () => ({
  cert: vi.fn(() => ({})),
  getApps: vi.fn(() => [{}]), // already initialised: skip the service-account parse
  initializeApp: vi.fn(),
}))
vi.mock("firebase-admin/messaging", () => ({
  getMessaging: () => ({ sendEachForMulticast }),
}))

import { invalidTokenIndexes, sendSmsPushToAgents, tokensForLine } from "./push"

describe("invalidTokenIndexes", () => {
  it("flags permanently-invalid tokens only", () => {
    const responses = [
      { success: true },
      { success: false, error: { code: "messaging/registration-token-not-registered" } },
      { success: false, error: { code: "messaging/internal-error" } },
      { success: false, error: { code: "messaging/invalid-registration-token" } },
    ]
    expect(invalidTokenIndexes(responses)).toEqual([1, 3])
  })

  it("handles empty input", () => {
    expect(invalidTokenIndexes([])).toEqual([])
  })
})

describe("tokensForLine", () => {
  const devices = [
    { fcm_token: "t1", user_id: "a" },
    { fcm_token: "t2", user_id: "tlp" },
    { fcm_token: "t3", user_id: "tlp" },
  ]

  it("keeps every token when nobody is blocked", () => {
    expect(tokensForLine(devices, new Set())).toEqual(["t1", "t2", "t3"])
  })

  it("drops all devices of a blocked user", () => {
    expect(tokensForLine(devices, new Set(["tlp"]))).toEqual(["t1"])
  })
})

// agent_devices: select("fcm_token, user_id") awaited; delete().in(...)
// line_restrictions: select("user_id, phone_number_ids") awaited
function makeAdmin(opts: {
  devices: { fcm_token: string; user_id: string }[]
  restrictions?: { user_id: string; phone_number_ids: string[] }[]
  restrictionsError?: unknown
}) {
  const from = vi.fn((table: string) => {
    if (table === "agent_devices") {
      return {
        select: vi.fn().mockResolvedValue({ data: opts.devices, error: null }),
        delete: vi.fn(() => ({ in: vi.fn().mockResolvedValue({ error: null }) })),
      }
    }
    if (table === "line_restrictions") {
      return {
        select: vi.fn().mockResolvedValue({
          data: opts.restrictions ?? [],
          error: opts.restrictionsError ?? null,
        }),
      }
    }
    throw new Error("unexpected table " + table)
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from } as any
}

describe("sendSmsPushToAgents", () => {
  const input = { conversationId: "c1", phoneNumberId: "L2", title: "t", body: "b" }
  const devices = [
    { fcm_token: "t1", user_id: "a" },
    { fcm_token: "t2", user_id: "tlp" },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    sendEachForMulticast.mockResolvedValue({ responses: [] })
  })

  it("skips the devices of a member restricted to another line", async () => {
    const admin = makeAdmin({
      devices,
      restrictions: [{ user_id: "tlp", phone_number_ids: ["L1"] }],
    })
    await sendSmsPushToAgents(admin, input)
    expect(sendEachForMulticast.mock.calls[0][0].tokens).toEqual(["t1"])
  })

  it("reaches a restricted member for a text on their own line", async () => {
    const admin = makeAdmin({
      devices,
      restrictions: [{ user_id: "tlp", phone_number_ids: ["L2"] }],
    })
    await sendSmsPushToAgents(admin, input)
    expect(sendEachForMulticast.mock.calls[0][0].tokens).toEqual(["t1", "t2"])
  })

  it("sends nothing, and does not throw, when the restriction read fails", async () => {
    const admin = makeAdmin({ devices, restrictionsError: new Error("db down") })
    await expect(sendSmsPushToAgents(admin, input)).resolves.toBeUndefined()
    expect(sendEachForMulticast).not.toHaveBeenCalled()
  })

  it("sends nothing when every device belongs to a blocked member", async () => {
    const admin = makeAdmin({
      devices: [{ fcm_token: "t2", user_id: "tlp" }],
      restrictions: [{ user_id: "tlp", phone_number_ids: ["L1"] }],
    })
    await sendSmsPushToAgents(admin, input)
    expect(sendEachForMulticast).not.toHaveBeenCalled()
  })
})
