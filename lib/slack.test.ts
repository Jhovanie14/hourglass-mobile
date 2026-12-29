import { describe, it, expect, vi, afterEach } from "vitest"
import {
  slackWebhookForLabel,
  escapeSlackText,
  buildAIRecordingMessage,
  buildAISummaryMessage,
  missingDetails,
  parseAISummaryResult,
  postToSlack,
} from "./slack"

const blockTexts = (message: { blocks: Record<string, unknown>[] }): string =>
  message.blocks.map((b) => JSON.stringify(b)).join("\n")

describe("slackWebhookForLabel", () => {
  it("prefers the per-label override, then the generic URL, then null", () => {
    const env = {
      SLACK_WEBHOOK_URL: "https://hooks.slack/general",
      SLACK_WEBHOOK_URL_TLP: "https://hooks.slack/tlp",
    }
    expect(slackWebhookForLabel("tlp", env)).toBe("https://hooks.slack/tlp")
    expect(slackWebhookForLabel("STR", env)).toBe("https://hooks.slack/general")
    expect(slackWebhookForLabel(null, env)).toBe("https://hooks.slack/general")
    expect(slackWebhookForLabel("TLP", {})).toBeNull()
  })

  it("normalizes odd labels into env-safe keys (no edge underscores)", () => {
    const env = { SLACK_WEBHOOK_URL_MY_BRAND: "https://hooks.slack/mb" }
    expect(slackWebhookForLabel("My Brand!", env)).toBe("https://hooks.slack/mb")
  })
})

describe("escapeSlackText", () => {
  it("escapes the three mrkdwn specials", () => {
    expect(escapeSlackText("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d")
  })
})

describe("buildAIRecordingMessage", () => {
  it("links the audio with expiry note", () => {
    const message = buildAIRecordingMessage({
      brandLabel: "TLP",
      caller: "+18325550100",
      url: "https://signed.example/rec.mp3",
      expiresInDays: 7,
    })
    const joined = blockTexts(message)
    expect(joined).toContain("https://signed.example/rec.mp3")
    expect(joined).toContain("7 days")
  })
})

describe("parseAISummaryResult", () => {
  const full = {
    why_they_called: "Price for a full detail on a Suburban",
    what_the_ai_did: "Quoted Express Complete Detail at $65",
    outcome: "Caller said they would think about it",
    knowledge_gaps: ["Asked if we are open Sunday"],
    at_risk: ["Wanted to book Saturday 10am"],
  }

  it("reads a structured object result", () => {
    expect(parseAISummaryResult([{ result: full }])).toEqual(full)
  })

  it("reads the same payload delivered as a JSON string", () => {
    expect(parseAISummaryResult([{ result: JSON.stringify(full) }])).toEqual(full)
  })

  it("accepts a partial object as long as one known field carries content", () => {
    expect(parseAISummaryResult([{ result: { outcome: "Took a message" } }])).toEqual({
      outcome: "Took a message",
    })
  })

  it("picks the structured insight out of a mixed results array", () => {
    expect(parseAISummaryResult([{ result: "some prose" }, { result: full }])).toEqual(full)
  })

  it("returns null for prose, malformed, empty, and unrelated shapes", () => {
    expect(parseAISummaryResult([{ result: "Caller asked about pricing" }])).toBeNull()
    expect(parseAISummaryResult([{ result: "{not json" }])).toBeNull()
    expect(parseAISummaryResult([{ result: { sentiment: "positive" } }])).toBeNull()
    expect(parseAISummaryResult([])).toBeNull()
    expect(parseAISummaryResult(undefined)).toBeNull()
  })

  it("recognizes the shape even when strict mode fills every field with nothing", () => {
    const empty = {
      why_they_called: "",
      what_the_ai_did: "",
      outcome: "",
      knowledge_gaps: [],
      at_risk: [],
    }
    expect(parseAISummaryResult([{ result: empty }])).toEqual({
      knowledge_gaps: [],
      at_risk: [],
    })
  })

  it("coerces a stringified list into an array and drops blank entries", () => {
    const parsed = parseAISummaryResult([
      { result: { outcome: "x", knowledge_gaps: "Sunday hours", at_risk: ["", "  "] } },
    ])
    expect(parsed?.knowledge_gaps).toEqual(["Sunday hours"])
    expect(parsed?.at_risk).toEqual([])
  })
})

describe("buildAISummaryMessage", () => {
  const baseArgs = {
    brandLabel: "The Launch Pad",
    caller: "+18325550100",
    durationSec: 102,
    dashboardUrl: "https://x.test/dashboard/calls",
  }

  const structured = [
    {
      result: {
        why_they_called: "Price for a full detail",
        what_the_ai_did: "Quoted $65 & mentioned the membership",
        outcome: "Will think about it",
        knowledge_gaps: ["Asked if we are open <Sunday>"],
        at_risk: ["Wanted to book Saturday"],
      },
    },
  ]

  it("renders every section of a structured summary with caller and duration", () => {
    const joined = blockTexts(buildAISummaryMessage({ ...baseArgs, results: structured }))
    expect(joined).toContain("The Launch Pad")
    expect(joined).toContain("+18325550100")
    expect(joined).toContain("1m 42s")
    expect(joined).toContain("Why they called")
    expect(joined).toContain("Price for a full detail")
    expect(joined).toContain("What the AI did")
    expect(joined).toContain("Outcome")
    expect(joined).toContain("What we're missing")
    expect(joined).toContain("At risk")
    expect(joined).toContain("Wanted to book Saturday")
    expect(joined).toContain("https://x.test/dashboard/calls")
  })

  it("escapes mrkdwn specials inside summary fields", () => {
    const joined = blockTexts(buildAISummaryMessage({ ...baseArgs, results: structured }))
    expect(joined).toContain("Quoted $65 &amp; mentioned the membership")
    expect(joined).toContain("open &lt;Sunday&gt;")
    expect(joined).not.toContain("<Sunday>")
  })

  it("always prints the missing-info note, even when nothing was flagged", () => {
    const joined = blockTexts(
      buildAISummaryMessage({
        ...baseArgs,
        results: [{ result: { outcome: "Took a message", knowledge_gaps: [], at_risk: [] } }],
      })
    )
    expect(joined).toContain("What we're missing")
    expect(joined).toContain("Nothing flagged")
  })

  it("renders a clean card, not raw JSON, for an all-empty strict result", () => {
    const joined = blockTexts(
      buildAISummaryMessage({
        ...baseArgs,
        results: [
          {
            result: {
              why_they_called: "",
              what_the_ai_did: "",
              outcome: "",
              knowledge_gaps: [],
              at_risk: [],
            },
          },
        ],
      })
    )
    expect(joined).toContain("What we're missing")
    expect(joined).toContain("Nothing flagged")
    expect(joined).not.toContain("why_they_called")
    expect(joined).not.toContain("At risk")
  })

  it("omits the at-risk section when nothing is at risk", () => {
    const joined = blockTexts(
      buildAISummaryMessage({
        ...baseArgs,
        results: [{ result: { outcome: "Took a message", at_risk: [] } }],
      })
    )
    expect(joined).not.toContain("At risk")
  })

  it("falls back to the raw insight text rather than posting an empty card", () => {
    const joined = blockTexts(
      buildAISummaryMessage({
        ...baseArgs,
        results: [{ result: "Caller asked about pricing" }, { result: { sentiment: "positive" } }],
      })
    )
    expect(joined).toContain("Caller asked about pricing")
    expect(joined).toContain("sentiment")
    expect(joined).toContain("What we're missing")
    expect(joined).toContain("+18325550100")
  })

  it("still posts a usable card when no insight was generated at all", () => {
    const joined = blockTexts(buildAISummaryMessage({ ...baseArgs, results: [] }))
    expect(joined).toContain("+18325550100")
    expect(joined).toContain("No summary generated")
    expect(joined).toContain("https://x.test/dashboard/calls")
  })

  it("keeps every section under Slack's 3000-char cap", () => {
    const long = "y".repeat(9000)
    const message = buildAISummaryMessage({
      ...baseArgs,
      results: [{ result: { why_they_called: long, knowledge_gaps: [long] } }],
    })
    for (const block of message.blocks) {
      const text = (block as { text?: { text?: string } }).text?.text
      if (text) expect(text.length).toBeLessThanOrEqual(3000)
    }
    expect(blockTexts(message)).toContain("yyy")
  })

  it("summarizes the call in message.text for notifications", () => {
    const message = buildAISummaryMessage({ ...baseArgs, results: structured })
    expect(message.text).toContain("The Launch Pad")
    expect(message.text).toContain("+18325550100")
  })
})

describe("the caller breakdown", () => {
  const args = {
    brandLabel: "The Launch Pad",
    caller: "+18325550100",
    durationSec: 102,
    dashboardUrl: null,
  }
  const cancellation = {
    call_type: "cancellation",
    caller_name: "Maria Lopez",
    callback_number: "713-555-0142",
    record_name: "Jose Lopez",
    record_phone: "713-555-0199",
    account_email: "jose@example.com",
    license_plate: "ABC1234",
    vehicle: "Toyota Camry",
    next_step: "Look up plate ABC1234 and call Maria back.",
    outcome: "Request passed on",
  }
  const order = {
    call_type: "order_follow_up",
    caller_name: "Maria Lopez",
    callback_number: "713-555-0142",
    record_name: "Maria Lopez",
    record_phone: "same as caller ID",
    order_number: "",
    ordered_from: "DoorDash",
    order_items: "Medium Combo",
    order_time: "around 6:15 PM",
    problem: "Mac was missing",
  }
  const card = (result: unknown) =>
    blockTexts(buildAISummaryMessage({ ...args, results: [{ result }] }))

  it("shows every detail of a cancellation, and nothing as not given", () => {
    const joined = card(cancellation)
    expect(joined).toContain("Cancellation request")
    for (const value of [
      "Maria Lopez",
      "713-555-0142",
      "Jose Lopez",
      "713-555-0199",
      "jose@example.com",
      "ABC1234",
      "Toyota Camry",
    ]) {
      expect(joined).toContain(value)
    }
    expect(joined).toContain("Name on account")
    expect(joined).toContain("Do first")
    expect(joined).toContain("Look up plate ABC1234 and call Maria back.")
    expect(joined).not.toContain("Not given")
  })

  it("puts the breakdown above the summary sections", () => {
    const joined = card(cancellation)
    expect(joined.indexOf("Do first")).toBeLessThan(joined.indexOf("Outcome"))
  })

  it("lists a missing order number as not given, and only that", () => {
    const joined = card(order)
    expect(joined).toContain("Order follow-up")
    expect(joined).toContain("Name on order")
    expect(joined).toContain("Not given")
    expect(missingDetails({ ...order, order_number: undefined })).toEqual(["Order number"])
  })

  it("replaces 'same as caller ID' with the real number", () => {
    const joined = card({ ...order, callback_number: "Same as caller ID" })
    expect(joined).not.toMatch(/same as caller ID/i)
    expect(joined).toContain("*Call back:* +18325550100")
    expect(joined).toContain("*Phone on order:* +18325550100")
  })

  it("keeps what an early hang-up left us and lists the rest", () => {
    expect(missingDetails({ call_type: "cancellation", record_name: "Jose" })).toEqual([
      "Caller's name",
      "Call back",
      "Phone on account",
      "License plate",
      "Vehicle",
      "Email",
    ])
    expect(missingDetails({ call_type: "message" })).toEqual([
      "Caller's name",
      "Call back",
      "Request",
    ])
  })

  it("has no not-given list for questions, sales calls, or old summaries", () => {
    expect(missingDetails({ call_type: "question" })).toEqual([])
    expect(missingDetails({ call_type: "sales" })).toEqual([])
    expect(missingDetails({ outcome: "Took a message" })).toEqual([])
    expect(card({ call_type: "question", outcome: "Answered" })).not.toContain("Not given")
  })

  it("flags a caller who never said who they are on someone else's account", () => {
    expect(missingDetails({ ...cancellation, caller_name: undefined })).toEqual(["Caller's name"])
  })

  it("counts a placeholder as not given instead of showing it", () => {
    for (const placeholder of ["Not provided", "N/A", "unknown", "None", "not given."]) {
      const joined = card({ ...order, order_number: placeholder })
      expect(joined, placeholder).toContain("*Not given:* Order number")
      expect(joined, placeholder).not.toContain("*Order number:*")
    }
  })

  it("treats an unknown call type as other", () => {
    expect(parseAISummaryResult([{ result: { call_type: "refund" } }])).toEqual({
      call_type: "other",
    })
    expect(card({ call_type: "constructor", outcome: "x" })).toContain("Other")
  })

  it("escapes details and keeps long ones under Slack's cap", () => {
    expect(card({ ...order, problem: "<b> & more" })).toContain("&lt;b&gt; &amp; more")
    const message = buildAISummaryMessage({
      ...args,
      results: [{ result: { ...order, request_details: "z".repeat(9000) } }],
    })
    for (const block of message.blocks) {
      const text = (block as { text?: { text?: string } }).text?.text
      if (text) expect(text.length).toBeLessThanOrEqual(3000)
    }
  })
})

describe("postToSlack", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("resolves on 200", async () => {
    const ok = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal("fetch", ok)
    await expect(
      postToSlack("https://hooks.slack/x", { text: "t", blocks: [] })
    ).resolves.toBeUndefined()
    expect(ok).toHaveBeenCalledOnce()
  })

  it("throws on non-2xx with the status in the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => "boom" })
    )
    await expect(postToSlack("https://hooks.slack/x", { text: "t", blocks: [] })).rejects.toThrow(
      /500/
    )
  })
})
