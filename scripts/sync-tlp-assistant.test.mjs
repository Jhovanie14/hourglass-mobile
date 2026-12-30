import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import {
  extractInstructions,
  ASSISTANT_NAME,
  DYNAMIC_VARIABLE_DEFAULTS,
  INSIGHT_INSTRUCTIONS,
  INSIGHT_SCHEMA,
} from "./sync-tlp-assistant.mjs"
import { CALL_TYPE_KEYS, SUMMARY_FIELDS } from "../lib/slack.ts"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DOC = readFileSync(resolve(ROOT, "docs/tlp-ai-assistant-instructions.md"), "utf8")
const CR = String.fromCharCode(13)
const FENCE = "`".repeat(3)

describe("extractInstructions", () => {
  // The regression this whole script exists for: on 2026-08-19 the live
  // assistant was found holding all 8k chars of the doc, meta text included.
  it("pulls only the §1 prompt out of the real doc", () => {
    const block = extractInstructions(DOC)
    expect(block).toMatch(/^You are the receptionist for The Launch Pad/)
    expect(block).not.toContain("Paste the block in")
    expect(block).not.toContain("[OPTIONAL]")
    expect(block).not.toContain("§5 Open:")
    expect(block.length).toBeLessThan(DOC.length / 2)
  })

  it("keeps the sections the prompt depends on", () => {
    const block = extractInstructions(DOC)
    for (const heading of [
      "HOW TO BE CONSISTENT",
      "PRICING",
      "{{ pricing }}",
      "BOOKINGS",
      "TRANSFERS",
      "TAKING A MESSAGE",
      "WHAT NOT TO DO",
    ]) {
      expect(block).toContain(heading)
    }
  })

  // Telnyx stores what we send. Leaving CRLF in makes the stored length differ
  // from the sent length, which turned the post-update verification into a
  // permanent false alarm on the first real sync.
  it("sends LF only, so the stored length matches what we sent", () => {
    expect(extractInstructions(DOC)).not.toContain(CR)
    const crlfDoc = ["## §1 Instructions block", FENCE, "abc", "def", FENCE].join(CR + "\n")
    expect(extractInstructions(crlfDoc)).toBe("abc\ndef")
  })

  it("does not promise a transfer the assistant has no tool for", () => {
    const block = extractInstructions(DOC)
    expect(block).toContain("You cannot transfer this call")
    expect(block).not.toContain("use the transfer tool")
  })

  it("throws rather than shipping the wrong text when the doc shape changes", () => {
    expect(() => extractInstructions("# no heading here")).toThrow(/heading not found/)
    expect(() => extractInstructions("## §1 Instructions block\n\nno fence")).toThrow(/no fenced/)
    expect(() => extractInstructions(`## §1 Instructions block\n${FENCE}\nunclosed`)).toThrow(
      /never closed/
    )
    expect(() => extractInstructions(`## §1 Instructions block\n${FENCE}\n\n${FENCE}`)).toThrow(
      /empty/
    )
  })
})

// The shared block is what the script actually syncs now. The TLP suite above
// still guards extractInstructions itself, but this is the file that reaches
// the live assistant, so it gets its own assertions.
const SHARED = readFileSync(resolve(ROOT, "docs/ai-receptionist-instructions.md"), "utf8")

describe("the shared brand-agnostic block", () => {
  it("is what the sync script points at", () => {
    const source = readFileSync(resolve(ROOT, "scripts/sync-tlp-assistant.mjs"), "utf8")
    expect(source).toContain('resolve(ROOT, "docs/ai-receptionist-instructions.md")')
  })

  it("extracts cleanly and carries no meta text", () => {
    const block = extractInstructions(SHARED)
    expect(block).toMatch(/^You are the receptionist for \{\{ brand_name \}\}/)
    expect(block).not.toContain("Do not paste this file")
    expect(block).not.toContain("§2 What it can")
    expect(block).not.toContain(CR)

    // Markdown structure is the honest signal that we took the prompt and not
    // the document: none of it survives extraction. This replaced a
    // `block.length < SHARED.length / 2` ratio on 2026-09-07, which asked the
    // same question by proxy and failed the moment §1 grew past half the file —
    // a correct extraction of a longer prompt, flagged as a broken one.
    expect(block).not.toMatch(/^#/m)
    expect(block).not.toMatch(/^> /m)
    expect(block).not.toContain("```")
  })

  it("names no brand — every brand fact arrives as a variable", () => {
    // The bug this prevents: one assistant serving two businesses, with the
    // car wash's policy hardcoded into the chicken shop's call.
    const block = extractInstructions(SHARED)
    expect(block).not.toMatch(/Launch Pad|car wash|Bucket Baddie|halal|wings/i)
  })

  it("declares every variable the routes actually send", () => {
    const block = extractInstructions(SHARED)
    for (const variable of [
      "{{ brand_name }}",
      "{{ brand_rules }}",
      "{{ pricing }}",
      "{{ hours }}",
      "{{ open_now }}",
      "{{ coupons }}",
    ]) {
      expect(block).toContain(variable)
    }
  })

  it("keeps the sections the prompt depends on", () => {
    const block = extractInstructions(SHARED)
    for (const heading of [
      "HOW TO BE CONSISTENT",
      "LISTENING FOR HOW THEY FEEL",
      "WHAT WE SELL AND WHAT IT COSTS",
      "HOURS",
      "DEALS",
      "TRANSFERS",
      "TAKING A MESSAGE",
      "IF A CALLER IS ABUSIVE OR TURNS THE CALL SEXUAL",
      "WHAT NOT TO DO",
    ]) {
      expect(block).toContain(heading)
    }
  })

  it("still refuses to promise a transfer", () => {
    const block = extractInstructions(SHARED)
    expect(block).toContain("You cannot transfer this call")
    expect(block).not.toContain("use the transfer tool")
  })

  it("tells the assistant to answer the person, not just the question", () => {
    const block = extractInstructions(SHARED)
    expect(block).toContain("Answer the person, not only the question")
    // The difference between empathy and a script reading empathy lines.
    expect(block).toContain("Do not perform sympathy")
    expect(block).toMatch(/Match their pace/)
  })

  // The section is read on its own because the rest of the prompt legitimately
  // mentions hanging up — "Close the call warmly … before you hang up" — and a
  // whole-block search for that phrase would match the good line.
  const abuseSection = () => {
    const block = extractInstructions(SHARED)
    const start = block.indexOf("IF A CALLER IS ABUSIVE")
    expect(start, "the abusive-caller section is missing").toBeGreaterThan(-1)
    return block.slice(start, block.indexOf("WHAT NOT TO DO", start))
  }

  it("lets an ordinary swear go rather than policing the caller", () => {
    // Someone frustrated is not abusing the receptionist, and pulling them up
    // on it turns a recoverable call into a complaint.
    const section = abuseSection()
    expect(section).toMatch(/is not abusing you/)
    expect(section).toMatch(/do not\s+ask them to mind their language/i)
    expect(section).toMatch(/Do not turn cold on/)
  })

  it("never threatens a consequence the assistant cannot deliver", () => {
    // Same class of bug as the old "use the transfer tool" line: a prompt that
    // promises something the assistant has no way to do. It cannot report,
    // flag, ban or escalate anyone, and The Launch Pad has NO hangup tool —
    // verified live 2026-09-11, `tools: []` — so it must never say it is
    // ending a call either.
    const section = abuseSection()
    expect(section).toMatch(/Never threaten a consequence you\s+cannot deliver/)
    expect(section).toMatch(/you cannot report a caller/)
    expect(section).not.toMatch(/end(ing)? the call|hang(ing)? up|disconnect/i)
  })

  it("does not lecture or repeat offensive language back", () => {
    const block = extractInstructions(SHARED)
    expect(block).toMatch(/Never repeat an offensive word back/)
    expect(block).toMatch(/never lecture a\ncaller/)
  })

  it("handles an empty open_now rather than assuming a clock", () => {
    const block = extractInstructions(SHARED)
    expect(block).toContain("Never work the current time out yourself")
    expect(block).toMatch(/If it says unknown/)
  })
})

describe("assistant identity and variable defaults", () => {
  it("does not name one brand on an assistant that serves several", () => {
    // Was "The Launch Pad Receptionist — Test" on the live assistant until
    // 2026-08-26 — brand-specific, and not a test.
    expect(ASSISTANT_NAME).not.toMatch(/Launch Pad|Bucket Baddie|Test/i)
  })

  it("defaults every variable the shared block reads", () => {
    const block = extractInstructions(SHARED)
    for (const key of Object.keys(DYNAMIC_VARIABLE_DEFAULTS)) {
      if (key === "agents_available" || key === "targets") continue
      expect(block).toContain(`{{ ${key} }}`)
    }
  })

  it("does not manage brand_name or brand_label", () => {
    // Per-assistant identity, not shared config. Each brand's own assistant
    // defaults them to its own name; syncing a shared value here blanked the
    // greeting to "Hi, thanks for calling ." on 2026-08-26.
    expect(DYNAMIC_VARIABLE_DEFAULTS).not.toHaveProperty("brand_name")
    expect(DYNAMIC_VARIABLE_DEFAULTS).not.toHaveProperty("brand_label")
  })

  it("defaults pricing to an empty string, never null", () => {
    // The live default was null, which risks rendering "null" into the prompt.
    expect(DYNAMIC_VARIABLE_DEFAULTS.pricing).toBe("")
    expect(DYNAMIC_VARIABLE_DEFAULTS.pricing).not.toBeNull()
  })

  it("defaults open_now to unknown rather than claiming open or shut", () => {
    expect(DYNAMIC_VARIABLE_DEFAULTS.open_now).toBe("unknown")
  })

  it("writes the Slack hand-off note in English even for a Spanish call", () => {
    // The agents team reads these in Slack and works in English. A note in
    // Spanish is a hand-off that does not happen.
    expect(INSIGHT_INSTRUCTIONS).toMatch(/WRITE THE NOTE IN\nENGLISH REGARDLESS/)
    expect(INSIGHT_INSTRUCTIONS).toMatch(/which language the\ncaller used/)
  })

  it("does not translate service names in the hand-off note either", () => {
    expect(INSIGHT_INSTRUCTIONS).toMatch(/do not translate is the name of a service/)
  })

  it("keeps every default falsy-or-unknown so it degrades to taking a message", () => {
    for (const [key, value] of Object.entries(DYNAMIC_VARIABLE_DEFAULTS)) {
      expect(typeof value, `${key} must be a string for Telnyx`).toBe("string")
      expect(["", "unknown", "false", "[]"], `${key} would assert something`).toContain(value)
    }
  })
})

// Added 2026-10-30. Roughly one AI call in five on The Launch Pad was a sales
// call, and the receptionist took a two-minute message from every one of them
// at $0.05 a minute. Silent callers got re-prompted into the void. Both now end
// the call — which also needs a hangup tool the Launch Pad assistant never had.
import { hangupToolUpdate, telephonySettingsFor } from "./sync-tlp-assistant.mjs"

describe("sales calls and silence", () => {
  const block = extractInstructions(SHARED)

  it("ends a sales call instead of taking a message for it", () => {
    const i = block.indexOf("SALES CALLS AND SOLICITORS")
    expect(i).toBeGreaterThan(-1)
    const section = block.slice(i, block.indexOf("\n\n", i + 400))
    expect(section).toMatch(/end the call/i)
    expect(section).toMatch(/do not take a message/i)
    expect(section).toMatch(/not interested/i)
  })

  it("still takes a message from a customer who asks for the owner", () => {
    const i = block.indexOf("SALES CALLS AND SOLICITORS")
    const section = block.slice(i, block.indexOf("\nSILENCE", i))
    expect(section).toMatch(/customer .*owner/i)
    expect(section).toMatch(/not a solicitor/i)
  })

  it("treats a recording or a phone menu as a call to end", () => {
    expect(block).toMatch(/press one|a recording/i)
  })

  it("asks a silent caller once more, then lets them go", () => {
    const i = block.indexOf("\nSILENCE\n")
    expect(i).toBeGreaterThan(-1)
    const section = block.slice(i, block.indexOf("\n\n", i + 20))
    expect(section).toMatch(/once more|one more time/i)
    expect(section).toMatch(/end the call/i)
  })
})

describe("hangupToolUpdate", () => {
  it("adds a hangup tool to an assistant that has none", () => {
    const update = hangupToolUpdate([])
    expect(update.tools.some((t) => t.type === "hangup")).toBe(true)
    expect(update.tools.find((t) => t.type === "hangup").hangup.description).toMatch(/end/i)
  })

  it("keeps the tools an assistant already has when it adds one", () => {
    const webhook = { type: "webhook", name: "lookup", webhook: {} }
    const update = hangupToolUpdate([webhook])
    expect(update.tools).toContain(webhook)
    expect(update.tools.filter((t) => t.type === "hangup")).toHaveLength(1)
  })

  // The first live sync (2026-10-30) echoed Bucket Baddie's portal-made shared
  // hangup tool back inside `tools` and Telnyx rejected the whole update:
  // "Only one tool of type 'hangup' is allowed per assistant. Found 2". A
  // shared tool is attached by reference; sending it again counts as a second
  // one. So when a hangup already exists, send NO tools field at all and
  // Telnyx keeps what it has.
  it("sends no tools field when a hangup tool already exists", () => {
    const existing = { type: "hangup", tool_id: "tool-1", shared: true, hangup: { description: "x" } }
    expect(hangupToolUpdate([existing])).toEqual({})
  })

  it("tolerates a missing tools field", () => {
    expect(hangupToolUpdate(undefined).tools.some((t) => t.type === "hangup")).toBe(true)
  })
})

describe("telephonySettingsFor", () => {
  const current = {
    default_texml_app_id: "123",
    time_limit_secs: 1800,
    user_idle_reply_secs: 10,
    user_idle_timeout_secs: null,
    recording_settings: { enabled: true, channels: "dual", format: "mp3" },
  }

  it("ends a call after the caller has been silent long enough", () => {
    const next = telephonySettingsFor(current)
    expect(next.user_idle_timeout_secs).toBeGreaterThanOrEqual(20)
    expect(next.user_idle_timeout_secs).toBeLessThanOrEqual(45)
  })

  it("re-prompts before it hangs up", () => {
    const next = telephonySettingsFor(current)
    expect(next.user_idle_reply_secs).toBeLessThan(next.user_idle_timeout_secs)
  })

  it("keeps everything else the portal has set, recording included", () => {
    const next = telephonySettingsFor(current)
    expect(next.recording_settings).toEqual(current.recording_settings)
    expect(next.default_texml_app_id).toBe("123")
    expect(next.time_limit_secs).toBe(1800)
  })

  it("works when the assistant has no telephony settings yet", () => {
    expect(telephonySettingsFor(undefined).user_idle_timeout_secs).toBeGreaterThan(0)
  })
})

describe("the caller breakdown in the hand-off note", () => {
  const flat = INSIGHT_INSTRUCTIONS.replace(/\s+/g, " ")

  it("requires every field, or Telnyx rejects the schema with a 400", () => {
    expect([...INSIGHT_SCHEMA.required].sort()).toEqual(
      Object.keys(INSIGHT_SCHEMA.properties).sort()
    )
    expect(INSIGHT_SCHEMA.additionalProperties).toBe(false)
  })

  it("offers exactly the call types and fields lib/slack.ts knows", () => {
    expect(INSIGHT_SCHEMA.properties.call_type.enum).toEqual(CALL_TYPE_KEYS)
    expect(Object.keys(INSIGHT_SCHEMA.properties).sort()).toEqual([...SUMMARY_FIELDS].sort())
  })

  it("explains every field it asks for", () => {
    for (const field of Object.keys(INSIGHT_SCHEMA.properties)) {
      expect(INSIGHT_INSTRUCTIONS, field).toContain(field)
    }
  })

  it("leaves blanks blank, and keeps only a corrected value", () => {
    expect(flat).toContain("empty string if the caller did not give it")
    expect(flat).toContain("use only the corrected version")
    expect(flat).toContain('"same as caller ID"')
  })

  it("does not call a question about cancelling a cancellation", () => {
    expect(flat).toContain("only asks how cancelling works is not a cancellation")
  })

  it("never files a promised callback as a question", () => {
    expect(flat).toContain("or the AI promised that someone would ring back")
  })

  it("does not call a delivery question an order follow-up", () => {
    expect(flat).toContain("Someone asking about delivery, the menu or how to order has not placed one")
  })

  it("does not report something the AI answered as missing", () => {
    expect(flat).toContain("Never list something the AI did answer")
  })

  it("marks a detail the caller never confirmed", () => {
    expect(flat).toContain('add " (not confirmed)"')
  })

  it("files a cancelled food order as an order, not a membership", () => {
    expect(flat).toContain("including cancelling or changing it")
  })
})

describe("taking a message in full", () => {
  const block = extractInstructions(SHARED).replace(/\s+/g, " ")

  it("reads back what the team will search by", () => {
    expect(block).toContain("phone number, license plate, email address or order number")
  })

  it("accepts the number they are ringing from without making them recite it", () => {
    expect(block).toContain("use the number they are ringing from, accept that")
  })

  it("asks again when the words make no sense, instead of turning a caller away", () => {
    expect(block).toContain("Never tell a caller they have the wrong number")
  })

  it("moves on when the caller does not have something", () => {
    expect(block).toContain("move on")
  })

  it("never asks for card details or a password", () => {
    expect(block).toContain("Never ask for card details or a password")
  })
})
