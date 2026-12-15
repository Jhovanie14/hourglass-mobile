import { describe, it, expect, vi } from "vitest"
import {
  blockedUserIds,
  getAllowedLineIds,
  getUsersBlockedFromLine,
  isLineAllowed,
  lineEditState,
  parentCallLineId,
  resolveLineIdForLabel,
  validateRestriction,
} from "./line-access"

describe("isLineAllowed", () => {
  it("unrestricted allows any line, including unknown", () => {
    expect(isLineAllowed(null, "L1")).toBe(true)
    expect(isLineAllowed(null, null)).toBe(true)
  })

  it("restricted allows only listed lines and never an unknown line", () => {
    expect(isLineAllowed(["L1"], "L1")).toBe(true)
    expect(isLineAllowed(["L1"], "L2")).toBe(false)
    expect(isLineAllowed(["L1"], null)).toBe(false)
    expect(isLineAllowed(["L1"], undefined)).toBe(false)
  })
})

describe("blockedUserIds", () => {
  const rows = [
    { user_id: "tlp", phone_number_ids: ["L1"] },
    { user_id: "both", phone_number_ids: ["L1", "L2"] },
  ]

  it("blocks users whose list excludes the line", () => {
    expect(blockedUserIds(rows, "L2")).toEqual(new Set(["tlp"]))
    expect(blockedUserIds(rows, "L1")).toEqual(new Set())
  })

  it("blocks every restricted user when the line is unknown", () => {
    expect(blockedUserIds(rows, null)).toEqual(new Set(["tlp", "both"]))
  })
})

describe("validateRestriction", () => {
  const known = ["L1", "L2"]

  it("accepts All lines for anyone", () => {
    expect(
      validateRestriction({ targetRole: "admin", lineIds: null, knownLineIds: known })
    ).toEqual({ ok: true })
  })

  it("rejects restricting an admin", () => {
    expect(
      validateRestriction({ targetRole: "admin", lineIds: ["L1"], knownLineIds: known }).ok
    ).toBe(false)
  })

  it("rejects an empty selection", () => {
    expect(
      validateRestriction({ targetRole: "agent", lineIds: [], knownLineIds: known }).ok
    ).toBe(false)
  })

  it("rejects a line that does not exist", () => {
    expect(
      validateRestriction({ targetRole: "agent", lineIds: ["nope"], knownLineIds: known }).ok
    ).toBe(false)
  })

  it("accepts known lines for an agent", () => {
    expect(
      validateRestriction({ targetRole: "agent", lineIds: ["L1"], knownLineIds: known })
    ).toEqual({ ok: true })
  })
})

// line_restrictions: select(cols).eq("user_id", id).maybeSingle()  (one member)
//                    select(cols)                                   (all rows, awaited)
function makeRestrictionsAdmin(opts: {
  one?: { phone_number_ids: string[] } | null
  all?: { user_id: string; phone_number_ids: string[] }[]
  error?: unknown
}) {
  const maybeSingle = vi
    .fn()
    .mockResolvedValue({ data: opts.one ?? null, error: opts.error ?? null })
  const eq = vi.fn(() => ({ maybeSingle }))
  const select = vi.fn(() => {
    const all = Promise.resolve({ data: opts.all ?? [], error: opts.error ?? null })
    return Object.assign(all, { eq })
  })
  const from = vi.fn((table: string) => {
    if (table === "line_restrictions") return { select }
    throw new Error("unexpected table " + table)
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: { from } as any, eq }
}

describe("getAllowedLineIds", () => {
  it("returns null (unrestricted) when the member has no row", async () => {
    const admin = makeRestrictionsAdmin({ one: null })
    expect(await getAllowedLineIds(admin.client, "u1")).toBeNull()
    expect(admin.eq).toHaveBeenCalledWith("user_id", "u1")
  })

  it("returns the member's lines when they have a row", async () => {
    const admin = makeRestrictionsAdmin({ one: { phone_number_ids: ["L1"] } })
    expect(await getAllowedLineIds(admin.client, "u1")).toEqual(["L1"])
  })

  it("throws when the read errors, so a failure is never read as unrestricted", async () => {
    const admin = makeRestrictionsAdmin({ error: new Error("db down") })
    await expect(getAllowedLineIds(admin.client, "u1")).rejects.toThrow(/db down/)
  })
})

describe("getUsersBlockedFromLine", () => {
  it("returns the members whose restriction excludes the line", async () => {
    const admin = makeRestrictionsAdmin({
      all: [
        { user_id: "tlp", phone_number_ids: ["L1"] },
        { user_id: "bb", phone_number_ids: ["L2"] },
      ],
    })
    expect(await getUsersBlockedFromLine(admin.client, "L1")).toEqual(new Set(["bb"]))
  })

  it("throws when the read errors", async () => {
    const admin = makeRestrictionsAdmin({ error: new Error("db down") })
    await expect(getUsersBlockedFromLine(admin.client, "L1")).rejects.toThrow(/db down/)
  })
})

// phone_numbers: select("id, label").eq("is_active", true)
function makeLinesAdmin(rows: { id: string; label: string }[], error: unknown = null) {
  const eq = vi.fn().mockResolvedValue({ data: rows, error })
  const select = vi.fn(() => ({ eq }))
  const from = vi.fn((table: string) => {
    if (table === "phone_numbers") return { select }
    throw new Error("unexpected table " + table)
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: { from } as any, from }
}

describe("resolveLineIdForLabel", () => {
  const lines = [
    { id: "L1", label: "The Launch Pad" },
    { id: "L2", label: "Bucket Baddie" },
  ]

  it("matches a label regardless of case and spacing", async () => {
    const admin = makeLinesAdmin(lines)
    expect(await resolveLineIdForLabel(admin.client, "the launch pad")).toBe("L1")
  })

  it("returns null when no line has the label", async () => {
    const admin = makeLinesAdmin(lines)
    expect(await resolveLineIdForLabel(admin.client, "Nobody")).toBeNull()
  })

  it("returns null when two lines share the label", async () => {
    const admin = makeLinesAdmin([...lines, { id: "L3", label: "THE LAUNCH PAD" }])
    expect(await resolveLineIdForLabel(admin.client, "The Launch Pad")).toBeNull()
  })

  it("returns null for a missing label without querying", async () => {
    const admin = makeLinesAdmin(lines)
    expect(await resolveLineIdForLabel(admin.client, null)).toBeNull()
    expect(admin.from).not.toHaveBeenCalled()
  })

  it("throws when the read errors", async () => {
    const admin = makeLinesAdmin([], new Error("db down"))
    await expect(resolveLineIdForLabel(admin.client, "The Launch Pad")).rejects.toThrow(/db down/)
  })
})

describe("parentCallLineId", () => {
  it("reads the line from a joined call object", () => {
    expect(parentCallLineId({ phone_number_id: "L1" })).toBe("L1")
  })
  it("reads the line from a one-element array", () => {
    expect(parentCallLineId([{ phone_number_id: "L1" }])).toBe("L1")
  })
  it("is null when the call is missing", () => {
    expect(parentCallLineId(null)).toBeNull()
    expect(parentCallLineId(undefined)).toBeNull()
    expect(parentCallLineId([])).toBeNull()
  })
})

describe("lineEditState", () => {
  it("lets an admin's lines be edited when a restriction row was left behind", () => {
    // Restricted as an agent, then promoted in the Supabase dashboard: the row
    // still filters their calls, so the admin screen must offer to clear it.
    expect(lineEditState("admin", ["L1"])).toBe("stale")
  })
  it("locks an admin who has no restriction", () => {
    expect(lineEditState("admin", null)).toBe("locked")
  })
  it("lets anyone else be edited", () => {
    expect(lineEditState("agent", null)).toBe("editable")
    expect(lineEditState("agent", ["L1"])).toBe("editable")
    expect(lineEditState(null, null)).toBe("editable")
  })
})
