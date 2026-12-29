// Slack delivery for AI-handled calls: pure message builders + one poster.
// Uses incoming webhooks (v1) — no bot token, no threads, no file uploads.

import { formatDuration } from "@/lib/format-duration"

export type SlackMessage = { text: string; blocks: Record<string, unknown>[] }

const SECTION_CHAR_BUDGET = 2800 // Slack caps section text at 3000 chars
const MAX_BLOCKS = 45 // well under Slack's 50-block message cap

/** Env key per brand: SLACK_WEBHOOK_URL_TLP beats SLACK_WEBHOOK_URL. */
export function slackWebhookForLabel(
  label: string | null | undefined,
  env: Record<string, string | undefined>
): string | null {
  if (label) {
    const key = `SLACK_WEBHOOK_URL_${label
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")}`
    if (env[key]) return env[key] ?? null
  }
  return env.SLACK_WEBHOOK_URL ?? null
}

/** Slack mrkdwn needs exactly these three escaped. */
export function escapeSlackText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function section(text: string): Record<string, unknown> {
  return { type: "section", text: { type: "mrkdwn", text } }
}

function context(text: string): Record<string, unknown> {
  return { type: "context", elements: [{ type: "mrkdwn", text }] }
}

/** Pack lines into as few ≤budget-char mrkdwn sections as possible; a single
 *  line longer than the budget is hard-sliced so nothing is ever dropped. */
function chunkLines(lines: string[], budget = SECTION_CHAR_BUDGET): string[] {
  const chunks: string[] = []
  let current = ""
  const push = () => {
    if (current) chunks.push(current)
    current = ""
  }
  for (const line of lines) {
    const pieces =
      line.length > budget
        ? Array.from({ length: Math.ceil(line.length / budget) }, (_, i) =>
            line.slice(i * budget, (i + 1) * budget)
          )
        : [line]
    for (const piece of pieces) {
      if (current && current.length + piece.length + 1 > budget) push()
      current = current ? `${current}\n${piece}` : piece
    }
  }
  push()
  return chunks
}

export function buildAIRecordingMessage(args: {
  brandLabel: string
  caller: string
  url: string
  expiresInDays: number
}): SlackMessage {
  const text = `🎙 *Recording — AI call · ${args.brandLabel}* (${escapeSlackText(args.caller)})\n<${args.url}|Listen> — link expires in ${args.expiresInDays} days`
  return {
    text: `Recording — AI call · ${args.brandLabel} · ${args.caller}`,
    blocks: [section(text)],
  }
}

/** The structured post-call insight we ask Telnyx for. Every field is optional:
 *  the model may legitimately have nothing to say, and one missing field must
 *  never cost us the whole Slack post. */
export type AICallSummary = {
  why_they_called?: string
  what_the_ai_did?: string
  outcome?: string
  knowledge_gaps?: string[]
  at_risk?: string[]
  /** One of CALL_TYPES' keys; the parser turns anything else into "other". */
  call_type?: string
  caller_name?: string
  callback_number?: string
  /** The name and phone ON the account or order, which may not be the caller's. */
  record_name?: string
  record_phone?: string
  account_email?: string
  license_plate?: string
  vehicle?: string
  order_number?: string
  ordered_from?: string
  order_items?: string
  order_time?: string
  problem?: string
  request_details?: string
  next_step?: string
}

const DETAIL_FIELDS = [
  "caller_name",
  "callback_number",
  "record_name",
  "record_phone",
  "account_email",
  "license_plate",
  "vehicle",
  "order_number",
  "ordered_from",
  "order_items",
  "order_time",
  "problem",
  "request_details",
] as const
type DetailField = (typeof DETAIL_FIELDS)[number]

const DETAIL_LABELS: Record<DetailField, string> = {
  caller_name: "Caller's name",
  callback_number: "Call back",
  record_name: "Name on account",
  record_phone: "Phone on account",
  account_email: "Email",
  license_plate: "License plate",
  vehicle: "Vehicle",
  order_number: "Order number",
  ordered_from: "Ordered from",
  order_items: "Items",
  order_time: "Ordered at",
  problem: "Problem",
  request_details: "Request",
}

/** What each kind of call must collect before anyone can act on it. Mirrors the
 *  call_type enum in scripts/sync-tlp-assistant.mjs — change both together. */
const CALL_TYPES = new Map<string, { title: string; expected: DetailField[] }>([
  [
    "cancellation",
    {
      title: "Cancellation request",
      expected: [
        "caller_name",
        "callback_number",
        "record_name",
        "record_phone",
        "license_plate",
        "vehicle",
        "account_email",
      ],
    },
  ],
  [
    "order_follow_up",
    {
      title: "Order follow-up",
      expected: [
        "caller_name",
        "callback_number",
        "record_name",
        "record_phone",
        "order_number",
        "ordered_from",
        "order_items",
        "order_time",
        "problem",
      ],
    },
  ],
  [
    "message",
    { title: "Message", expected: ["caller_name", "callback_number", "request_details"] },
  ],
  ["question", { title: "Question", expected: [] }],
  ["sales", { title: "Sales call", expected: [] }],
  ["other", { title: "Other", expected: [] }],
])

export const CALL_TYPE_KEYS = [...CALL_TYPES.keys()]

/** What a model writes when it should have left a detail blank. Shown as a
 *  value, "Not provided" would hide the gap it is describing. */
const PLACEHOLDER = /^(n\/?a|none|unknown|not (given|provided|stated|mentioned|specified|available))\.?$/i

function detailLabel(field: DetailField, callType: string | undefined): string {
  const label = DETAIL_LABELS[field]
  return callType === "order_follow_up" ? label.replace("on account", "on order") : label
}

/** Expected details the caller never gave. Worked out from the blanks here, not
 *  asked of the model, so a gap can never go unreported. */
export function missingDetails(summary: AICallSummary): string[] {
  const expected = CALL_TYPES.get(summary.call_type ?? "")?.expected ?? []
  return expected
    .filter((field) => !summary[field])
    .map((field) => detailLabel(field, summary.call_type))
}

/** Who called and what they need, one per line. The model never sees caller ID,
 *  so "same as caller ID" is swapped for the real number here. */
function detailLines(summary: AICallSummary, caller: string): string[] {
  return DETAIL_FIELDS.flatMap((field) => {
    const value = summary[field]
    if (!value) return []
    const shown = /^same as caller id\.?$/i.test(value) ? caller : value
    return [`*${detailLabel(field, summary.call_type)}:* ${escapeSlackText(shown)}`]
  })
}

const TEXT_FIELDS = [
  "why_they_called",
  "what_the_ai_did",
  "outcome",
  "call_type",
  ...DETAIL_FIELDS,
  "next_step",
] as const
const LIST_FIELDS = ["knowledge_gaps", "at_risk"] as const
export const SUMMARY_FIELDS: readonly string[] = [...TEXT_FIELDS, ...LIST_FIELDS]

/** A model asked for an array will sometimes hand back a single string. Blank
 *  entries are dropped so an empty slot never renders as a stray bullet. */
function toStringList(value: unknown): string[] | null {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed === "" ? [] : [trimmed]
  }
  if (!Array.isArray(value)) return null
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value))
    } catch {
      return null // prose insight, or truncated JSON — the caller falls back
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/**
 * Telnyx insight results → our summary shape, or null when nothing in the array
 * matches it. Null is the signal to render the raw insight text instead, which
 * is what stops an insight-group change from silently emptying Slack.
 */
export function parseAISummaryResult(
  results: Array<{ insight_id?: string; result?: unknown }> | null | undefined
): AICallSummary | null {
  for (const { result } of results ?? []) {
    const raw = asObject(result)
    if (!raw) continue

    // Recognition is by shape, not by content. Telnyx enforces strict schemas,
    // so the model must return every field on every call and signals "I
    // have nothing" with an empty string or an empty array. Requiring content
    // here would send a quiet call down the raw-JSON fallback path.
    const summary: AICallSummary = {}
    let sawKnownField = false

    for (const field of TEXT_FIELDS) {
      const value = raw[field]
      if (typeof value !== "string") continue
      sawKnownField = true
      const trimmed = value.trim()
      if (trimmed !== "") summary[field] = trimmed
    }
    for (const field of LIST_FIELDS) {
      const list = toStringList(raw[field])
      if (list === null) continue
      sawKnownField = true
      summary[field] = list
    }

    for (const field of DETAIL_FIELDS) {
      if (PLACEHOLDER.test(summary[field] ?? "")) delete summary[field]
    }
    if (summary.call_type && !CALL_TYPES.has(summary.call_type)) summary.call_type = "other"
    if (sawKnownField) return summary
  }
  return null
}

/** Heading + body as one or more ≤budget sections, so a long field can never
 *  breach Slack's 3000-char section cap. */
function labeledSection(heading: string, lines: string[]): Record<string, unknown>[] {
  return chunkLines([heading, ...lines]).map(section)
}

function bullets(entries: string[]): string[] {
  return entries.map((entry) => `• ${escapeSlackText(entry)}`)
}

/**
 * The one Slack message per AI call. The team asked for summaries rather than
 * transcripts, so the transcript now stops at the dashboard and this card
 * carries the "what we're missing" note — printed on every call, flagged or
 * not, because an absent note reads as "nothing to report" when what it really
 * means is "nobody looked".
 */
export function buildAISummaryMessage(args: {
  brandLabel: string
  caller: string
  durationSec: number | null
  results: Array<{ insight_id?: string; result?: unknown }> | null | undefined
  dashboardUrl?: string | null
}): SlackMessage {
  const duration = formatDuration(args.durationSec ?? 0)
  const summary = parseAISummaryResult(args.results)
  const callType = CALL_TYPES.get(summary?.call_type ?? "")?.title
  const title = [`AI call · ${args.brandLabel}`, callType].filter(Boolean).join(" · ")

  const blocks: Record<string, unknown>[] = [
    {
      type: "header",
      text: { type: "plain_text", text: `🤖 ${title}`, emoji: true },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Caller:*\n${escapeSlackText(args.caller)}` },
        { type: "mrkdwn", text: `*Duration:*\n${duration}` },
      ],
    },
    { type: "divider" },
  ]

  if (summary) {
    const { why_they_called, what_the_ai_did, outcome, next_step } = summary
    const details = detailLines(summary, args.caller)
    if (details.length > 0) blocks.push(...labeledSection("📇 *Details*", details))
    const missing = missingDetails(summary)
    if (missing.length > 0) blocks.push(section(`❓ *Not given:* ${missing.join(", ")}`))
    if (next_step) blocks.push(...labeledSection("👉 *Do first*", [escapeSlackText(next_step)]))
    if (why_they_called) {
      blocks.push(...labeledSection("*Why they called*", [escapeSlackText(why_they_called)]))
    }
    if (what_the_ai_did) {
      blocks.push(...labeledSection("*What the AI did*", [escapeSlackText(what_the_ai_did)]))
    }
    if (outcome) {
      blocks.push(...labeledSection("*Outcome*", [escapeSlackText(outcome)]))
    }
    const gaps = summary.knowledge_gaps ?? []
    blocks.push(
      ...labeledSection(
        "⚠️ *What we're missing*",
        gaps.length > 0 ? bullets(gaps) : ["_Nothing flagged._"]
      )
    )
    const atRisk = summary.at_risk ?? []
    if (atRisk.length > 0) blocks.push(...labeledSection("💸 *At risk*", bullets(atRisk)))
  } else {
    // No structured insight: print whatever Telnyx did return rather than
    // nothing, so a prompt or insight-group change degrades to noisy, not blank.
    const raw = (args.results ?? []).map(({ result }) =>
      typeof result === "string" ? escapeSlackText(result) : escapeSlackText(JSON.stringify(result))
    )
    blocks.push(...labeledSection("*Summary*", raw.length > 0 ? raw : ["_No summary generated._"]))
    blocks.push(
      ...labeledSection("⚠️ *What we're missing*", [
        "_Not captured — the insight didn't return the structured fields._",
      ])
    )
  }

  const trimmed = blocks.slice(0, MAX_BLOCKS)
  if (blocks.length > MAX_BLOCKS) {
    trimmed.push(context("Summary truncated — open the dashboard for the rest."))
  }
  if (args.dashboardUrl) {
    trimmed.push(context(`<${args.dashboardUrl}|Open dashboard for the full transcript>`))
  }

  return {
    text: `${title} · ${args.caller} (${duration})`,
    blocks: trimmed,
  }
}

/** POST to an incoming webhook. Throws on non-2xx so callers can log. */
export async function postToSlack(webhookUrl: string, message: SlackMessage): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Slack webhook failed: ${res.status} ${body.slice(0, 200)}`)
  }
}
