#!/usr/bin/env node
// Push the repo's receptionist config to the live Telnyx assistant:
//
//   1. `instructions` <- the §1 fenced block of docs/ai-receptionist-instructions.md
//   2. the call-summary insight + its group, attached to the assistant
//   3. the assistant's name, description and dynamic-variable DEFAULTS
//
// Why this exists: on 2026-08-19 the assistant's `instructions` field was found
// to hold the ENTIRE 8k-char markdown doc — the "paste the block in §1" meta
// text, the open questions, all of it — because that step was manual. Extract
// it in code and the mistake cannot happen twice.
//
// Usage:  node scripts/sync-tlp-assistant.mjs [--dry-run]
// Env:    TELNYX_API_KEY, TELNYX_AI_ASSISTANT_ID (both read from .env.local)

import { readFileSync } from "node:fs"
import {
  BRAND_PROMPTS,
  bakeInstructions,
  greetingFor,
  voiceSpeaksMoreThanOneLanguage,
} from "./brand-prompts.mjs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
// The shared, brand-agnostic block. One assistant serves every AI brand; each
// brand's prices and policy arrive as dynamic variables at call time, so this
// file is the only prompt there is. The old per-brand TLP doc is superseded.
const DOC = resolve(ROOT, "docs/ai-receptionist-instructions.md")
const API = "https://api.telnyx.com/v2"
const DRY_RUN = process.argv.includes("--dry-run")

// Matched by NAME against what already exists in Telnyx, so renaming these
// creates a second insight and a second group rather than renaming the live
// ones. They read as TLP-only and are not — leave them until someone is willing
// to clean up the orphans in the portal afterwards.
// One assistant serves every AI brand, so its name should not claim one. The
// live name was "The Launch Pad Receptionist — Test" until 2026-08-26: wrong on
// both counts — brand-specific, and not a test. Callers never hear this; it is
// the portal label only.
export const ASSISTANT_NAME = "Hourglass AI Receptionist"
const ASSISTANT_DESCRIPTION =
  "Shared receptionist for every AI-enabled brand. Brand facts (menu, prices, policy, hours) arrive as dynamic variables at call time — see docs/ai-receptionist-instructions.md."

/**
 * Fallbacks Telnyx substitutes when a variable is not supplied — the
 * dynamic-variables webhook failed, or the start command never set it.
 *
 * EVERY VALUE HERE MUST DEGRADE TO "I don't have that, can I take a message?".
 * That is the one answer that is never wrong for any brand. The live defaults
 * before this script owned them were `brand_name: "The Launch Pad"` and
 * `pricing: null` — the first greets a chicken shop caller by a car wash's
 * name, the second risks rendering the literal string "null" into the prompt.
 *
 * Empty `brand_name` leaves the greeting as "Thanks for calling." That is
 * slightly clipped, and it is the correct trade: a missing name is a stumble,
 * the wrong name is a different business.
 *
 * Telnyx stores these as strings, booleans and arrays included.
 */
export const DYNAMIC_VARIABLE_DEFAULTS = {
  // brand_name, brand_label and brand_rules are ABSENT on purpose: they are
  // baked into each brand's instructions at sync time (see brand-prompts.mjs),
  // so no webhook result can substitute another brand's identity or policy.
  // What remains is only what genuinely changes call to call.
  pricing: "",
  hours: "",
  open_now: "unknown",
  coupons: "",
  agents_available: "false",
  targets: "[]",
}

const INSIGHT_NAME = "TLP call summary"
const INSIGHT_GROUP_NAME = "TLP Receptionist"

/** The hand-off note the agents team reads in Slack. Written as one structured
 *  insight rather than several so the fields can never arrive half-populated,
 *  and so the format is identical on every call. */
export const INSIGHT_INSTRUCTIONS = `You are reviewing a finished phone call between a business's AI receptionist
and a caller. Write a factual hand-off note for the human team.

The business differs from call to call — a car wash, a chicken shop — so take
what it sells from the transcript itself and never assume an industry.

Report only what is in the transcript. Never guess at intent, and never invent a
name, number, price, or promise that was not actually said.

Some lines are answered in more than one language, so the call may have been
held wholly or partly in a language other than English. WRITE THE NOTE IN
ENGLISH REGARDLESS — the team reading it in Slack works in English, and a note
they cannot read is a hand-off that does not happen. Translate what was said.
The one thing you do not translate is the name of a service or plan: give those
exactly as the AI said them, and say in why_they_called which language the
caller used.

why_they_called — one sentence, the caller's own reason, in plain past tense.

what_the_ai_did — one or two sentences: what was quoted, explained, or
collected. Name items and services exactly as the AI named them. If a message was taken,
say so and include the caller's name and callback number as they gave them.

outcome — one short sentence on how the call ended: message taken, question
answered, caller declined, caller hung up, and so on.

knowledge_gaps — every question the AI could not answer, one entry each, phrased
as the missing fact rather than the exchange: "Sunday opening hours", "whether
we cater for 50 people", "price for a ceramic coating". Include anything the AI
deflected, said it did not have, or promised someone would check. Never list
something the AI did answer, even if the caller hung up during the answer. Empty
array if the AI answered everything it was asked.

at_risk — every point where the business may have lost or nearly lost the job,
one entry each: the caller wanted to book and could not, asked for a human and
got a message instead, reacted badly to a price, went quiet, or hung up before
they were helped. Say what happened and what it was about. Empty array if
nothing was at risk.

call_type — the kind of call:
- cancellation: the caller wants to cancel a membership or subscription. Someone
  who only asks how cancelling works is not a cancellation.
- order_follow_up: the caller is asking about, or has a problem with, an order
  they already placed, including cancelling or changing it. Someone asking about
  delivery, the menu or how to order has not placed one: that is a question.
- message: any other call where a message was taken, the team has something to
  do, or the AI promised that someone would ring back.
- question: the AI answered it fully and nobody needs to follow up.
- sales: the caller was selling something.
- other: silence, a wrong number, a recording, or anything else.
If a call covers two things, choose the one the team must act on; if that is
both, choose cancellation or order_follow_up over message. Put the other one in
request_details, with every specific the caller gave about it.

THE CALLER'S DETAILS. The attendant searches by these, so a wrong one is worse
than a blank one. Each is an empty string if the caller did not give it. Copy
names, numbers, plates and emails exactly as the caller confirmed them. If they
corrected something, use only the corrected version. If a phone number, plate,
email or order number was said but never confirmed — they hung up, or the AI did
not read it back — keep it and add " (not confirmed)" after it. If they said to use the
number they are calling from, write exactly "same as caller ID".

caller_name — the person on the phone.
callback_number — the number they asked to be rung back on.
record_name — the full name on the account or order. If the caller gave one name
for themselves and the account or order is theirs, it is the same name.
record_phone — the phone number on the account or order. Do not assume it is the
callback number unless the caller said so.
account_email — the email on the account.
license_plate — letters and digits only.
vehicle — make and model.
order_number — the order number.
ordered_from — our website, the delivery app by name, or in person.
order_items — what they ordered.
order_time — when they ordered, in their words.
problem — what is wrong with the order, and what they want done about it.
request_details — every other specific that matters: dates, amounts, which
service, a reason they volunteered for cancelling.

next_step — one instruction to the attendant: the first thing to do before
ringing back, such as which detail to look the account or order up by. Use only
details from this call. Never say something has been cancelled, refunded or
fixed. Empty string if nobody needs to do anything.

Both arrays default to empty. Do not pad them with anything the caller did not
actually raise.`

/** Mirrors AICallSummary in lib/slack.ts — change both together.
 *
 *  Telnyx enforces OpenAI-style strict structured output: `additionalProperties`
 *  must be false on every object, and `required` must list every property.
 *  Omitting either is a 400 (code 10015). "Required" here means the key is
 *  always present, not that it carries content — the model returns an empty
 *  string or an empty array when it has nothing, which lib/slack.ts treats the
 *  same as absent. */
export const INSIGHT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    why_they_called: { type: "string", description: "The caller's reason, one sentence." },
    what_the_ai_did: { type: "string", description: "What the AI quoted, explained or collected." },
    outcome: { type: "string", description: "How the call ended, one short sentence." },
    knowledge_gaps: {
      type: "array",
      items: { type: "string" },
      description: "Facts the AI did not have. Empty if it answered everything.",
    },
    at_risk: {
      type: "array",
      items: { type: "string" },
      description: "Business that may have been lost. Empty if nothing was at risk.",
    },
    call_type: {
      type: "string",
      enum: ["cancellation", "order_follow_up", "message", "question", "sales", "other"],
      description: "What kind of call this was.",
    },
    caller_name: { type: "string", description: "The caller's own name." },
    callback_number: { type: "string", description: "Number to ring back." },
    record_name: { type: "string", description: "Full name on the account or order." },
    record_phone: { type: "string", description: "Phone number on the account or order." },
    account_email: { type: "string", description: "Email on the account." },
    license_plate: { type: "string", description: "License plate, exactly as confirmed." },
    vehicle: { type: "string", description: "Make and model." },
    order_number: { type: "string", description: "Order number, exactly as confirmed." },
    ordered_from: { type: "string", description: "Website, which delivery app, or in person." },
    order_items: { type: "string", description: "What they ordered." },
    order_time: { type: "string", description: "When they ordered, as they said it." },
    problem: { type: "string", description: "What is wrong with the order." },
    request_details: { type: "string", description: "Specifics of the request not covered by another field." },
    next_step: { type: "string", description: "The first thing the attendant should do." },
  },
  required: [
    "why_they_called",
    "what_the_ai_did",
    "outcome",
    "knowledge_gaps",
    "at_risk",
    "call_type",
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
    "next_step",
  ],
}

/** The §1 block and nothing else: the first fenced block after the §1 heading. */
export function extractInstructions(markdown) {
  const heading = markdown.indexOf("## §1 Instructions block")
  if (heading === -1) throw new Error("docs: '## §1 Instructions block' heading not found")
  const open = markdown.indexOf("```", heading)
  if (open === -1) throw new Error("docs: no fenced block after the §1 heading")
  const start = markdown.indexOf("\n", open) + 1
  const close = markdown.indexOf("```", start)
  if (close === -1) throw new Error("docs: §1 fenced block is never closed")
  // core.autocrlf hands us CRLF on checkout. Send LF: the model has no use for
  // carriage returns, and leaving them in makes the byte count differ from what
  // we sent, which turns the post-update verification into a permanent false
  // alarm.
  const block = markdown.slice(start, close).replaceAll("\r\n", "\n").trim()
  if (block.length === 0) throw new Error("docs: §1 fenced block is empty")
  if (block.includes("Paste the block in")) {
    throw new Error("docs: extracted the meta text, not the prompt — check the §1 heading")
  }
  return block
}

function loadEnv() {
  const env = { ...process.env }
  try {
    for (const line of readFileSync(resolve(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
      const eq = line.indexOf("=")
      if (eq === -1 || line.trimStart().startsWith("#")) continue
      const key = line.slice(0, eq).trim()
      if (!env[key]) env[key] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "")
    }
  } catch {
    // no .env.local — rely on the real environment
  }
  return env
}

async function telnyx(apiKey, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 400)}`)
  return text ? JSON.parse(text) : null
}

async function ensureInsight(apiKey) {
  const { data: insights } = await telnyx(apiKey, "GET", "/ai/conversations/insights")
  const existing = insights?.find((i) => i.name === INSIGHT_NAME)
  const payload = {
    name: INSIGHT_NAME,
    instructions: INSIGHT_INSTRUCTIONS,
    json_schema: INSIGHT_SCHEMA,
  }
  if (existing) {
    await telnyx(apiKey, "PUT", `/ai/conversations/insights/${existing.id}`, payload)
    console.log(`↻ updated insight "${INSIGHT_NAME}" (${existing.id})`)
    return existing.id
  }
  const { data } = await telnyx(apiKey, "POST", "/ai/conversations/insights", payload)
  console.log(`+ created insight "${INSIGHT_NAME}" (${data.id})`)
  return data.id
}

async function ensureGroup(apiKey, insightId) {
  const { data: groups } = await telnyx(apiKey, "GET", "/ai/conversations/insight-groups")
  let group = groups?.find((g) => g.name === INSIGHT_GROUP_NAME)
  if (!group) {
    const created = await telnyx(apiKey, "POST", "/ai/conversations/insight-groups", {
      name: INSIGHT_GROUP_NAME,
      description: "Post-call hand-off note for the agents team (see lib/slack.ts).",
    })
    group = created.data
    console.log(`+ created insight group "${INSIGHT_GROUP_NAME}" (${group.id})`)
  }
  if (!group.insights?.some((i) => i.id === insightId)) {
    await telnyx(
      apiKey,
      "POST",
      `/ai/conversations/insight-groups/${group.id}/insights/${insightId}/assign`,
      {}
    )
    console.log(`+ assigned the insight to the group`)
  }
  return group.id
}

/**
 * How the receptionist paces itself.
 *
 * The account defaults had `voice_speed: 1` with every endpointing threshold at
 * 0.1s, which is what made it feel rushed and robotic: it began speaking a
 * tenth of a second after the caller stopped making noise, so any mid-sentence
 * pause got talked over.
 *
 * `on_number_seconds` matters most. Taking a message is this assistant's main
 * job, and people read a phone number in groups with gaps between them. At
 * 0.1s it interrupted halfway through and captured half a number.
 *
 * SLOWED AGAIN 2026-09-07, on the owner's ear rather than a metric: the first
 * pass (0.9 / 0.5 / 0.3 / 0.8 / 1.2) still answered too quickly to sound like a
 * person. Every value here is a deliberate step down from that, not a guess.
 *
 * There is a ceiling on this, which is why the numbers are not lower still. Past
 * roughly a second and a half of silence before replying, a phone caller reads
 * the gap as a dropped call and starts talking again — so the fix for "it feels
 * rushed" stops being longer waits and becomes the wording in the HOW YOU SOUND
 * section of the prompt. Change that before lowering these any further.
 *
 * VOICE_SPEED IS BACK TO 1 (2026-09-11), and the endpointing stays slow. These
 * were two different fixes for one complaint and only the endpointing ones were
 * ever the answer. "Rushed and robotic" was the assistant REPLYING a tenth of a
 * second after the caller stopped — a latency problem, fixed by the four
 * thresholds below. Dragging the speaking rate down to 0.85 came along for the
 * ride and fixed nothing; it made the assistant talk like it was tired.
 *
 * It was also tuned by ear on KokoroTTS and never re-checked after the voice
 * changed to Azure Ava on 2026-09-10. Azure applies rate as prosody scaling,
 * which stretches the words themselves, and the client reported a dragging
 * greeting the next morning. 0.85 also made every call ~18% longer, which is
 * billed per minute.
 *
 * If someone wants it slower again: change the wording in HOW YOU SOUND first,
 * then the endpointing. Reach for voice_speed last, and re-audition it against
 * the voice actually in use rather than inheriting a number tuned for another.
 *
 * The voice itself is NOT managed here — whichever voice is chosen in the
 * portal is preserved, unless the brand declares one. Only pacing is overwritten.
 */
const SPEECH = {
  voice_speed: 1.0,
  wait_seconds: 0.8,
  on_punctuation_seconds: 0.5,
  on_no_punctuation_seconds: 1.2,
  on_number_seconds: 2.0,
}

/**
 * How long a silent caller is given.
 *
 * Telnyx bills the receptionist per minute, so a caller who hangs on saying
 * nothing is paid for until THEY hang up. `user_idle_reply_secs` is how long
 * the assistant waits before checking in ("are you still there?");
 * `user_idle_timeout_secs` is how long before Telnyx ends the assistant's part
 * of the call outright. The prompt's SILENCE section asks once and lets them
 * go; this is the backstop for when the model does not. 30 seconds is three
 * check-ins — long enough that someone fumbling for a pen is not cut off.
 */
export const USER_IDLE_REPLY_SECS = 10
export const USER_IDLE_TIMEOUT_SECS = 30

export function telephonySettingsFor(current) {
  return {
    ...(current ?? {}),
    user_idle_reply_secs: USER_IDLE_REPLY_SECS,
    user_idle_timeout_secs: USER_IDLE_TIMEOUT_SECS,
  }
}

/**
 * Make sure the assistant can actually end a call.
 *
 * Found on 2026-10-30: The Launch Pad's assistant had `tools: []`, so every
 * "end the call" in its prompt — the warm close, the solicitor rule, the
 * silence rule — was an instruction it had no way to carry out. It talked
 * until the caller hung up, and sales calls ran to two minutes each. Bucket
 * Baddie's had a portal-made "Default hangup" tool, which is kept as is.
 *
 * Only a hangup is added, and only when none exists. When one does, NO
 * `tools` field is sent at all: the first live sync echoed Bucket Baddie's
 * shared hangup tool back and Telnyx rejected the update with "Only one tool
 * of type 'hangup' is allowed per assistant. Found 2" — a shared tool is
 * attached by reference, so re-sending it counts as a second one. Omitting the
 * field leaves whatever the assistant has untouched, which is what the old
 * sync always did.
 */
export const HANGUP_TOOL = {
  type: "hangup",
  hangup: {
    description:
      "End the call. Use it when the conversation is over and the caller has been " +
      "thanked, when the caller is a salesperson or a recording, or when the caller " +
      "has stayed silent after being asked twice.",
  },
}

export function hangupToolUpdate(tools) {
  const existing = Array.isArray(tools) ? tools : []
  if (existing.some((t) => t?.type === "hangup")) return {}
  return { tools: [...existing, HANGUP_TOOL] }
}

/**
 * Speech-to-text, derived from the brand rather than left to the portal.
 *
 * WHY THIS IS MANAGED HERE NOW. It was portal-only until bilingual, which made
 * it the one setting the whole feature depends on that nothing in the repo
 * verified: `language: "en"` forces Spanish audio through an English acoustic
 * model, so it comes back as English gibberish and the model never sees Spanish
 * at all. No prompt wording survives that. Someone flipping it back in the
 * portal would break every Spanish call and no test, sync or check would notice.
 *
 * `"multi"` is Deepgram Flux Multilingual, auto-detecting across all ten of its
 * languages. Telnyx also offers `"auto"`, which detects once and then applies a
 * single-language hint — lower latency and better per-language accuracy, but it
 * commits to one language. We do NOT use it: a caller who opens in English and
 * slides into Spanish mid-sentence ("hola, quiero el Quick Exterior Wash") is
 * the normal case on this line, and the half of that sentence `"auto"` is most
 * likely to mis-hear is the service name — the part that drives the quote.
 *
 * NO LANGUAGE HINTS, and not for want of trying. Deepgram's own guidance is to
 * hint `["en","es"]` for a known bilingual line, and Telnyx's assistant API
 * validates the field (a string is rejected with "Expected array type") — but
 * it does not persist it. Verified 2026-09-10 against the live assistant in
 * three shapes: `transcription.settings.language_hints` and
 * `transcription.language_hints`, array and CSV. Every accepted write read back
 * as null. Setting it here would be a line of code that looks like it tunes
 * accuracy and does nothing, so it is deliberately absent. Re-test before
 * assuming this is still true.
 *
 * The MODEL is preserved, like the voice: whatever is chosen in the portal
 * stays. Only the language field is ours.
 */
function transcriptionFor(brand, current) {
  return {
    ...(current ?? {}),
    language: brand.secondLanguage ? "multi" : "en",
  }
}

const BASE_URL = (process.env.APP_BASE_URL ?? "https://www.megestic.com").replace(/\/$/, "")

function assistantConfig(brand, sharedBlock) {
  return {
    name: `${brand.displayName} Receptionist`,
    instructions: bakeInstructions(sharedBlock, brand),
    greeting: greetingFor(brand),
    dynamic_variables_webhook_url: `${BASE_URL}/api/webhooks/telnyx/ai/variables/${brand.slug}`,
    dynamic_variables: DYNAMIC_VARIABLE_DEFAULTS,
  }
}

async function syncBrand(apiKey, brand, sharedBlock, groupId, env) {
  const assistantId = env[brand.assistantIdEnv]?.trim()
  if (!assistantId) {
    console.log(`\n— ${brand.label}: ${brand.assistantIdEnv} not set, skipping`)
    return { skipped: true }
  }

  const cfg = assistantConfig(brand, sharedBlock)
  console.log(`\n— ${brand.label} (${assistantId})`)
  console.log(`  instructions: ${cfg.instructions.length} chars`)
  console.log(`  webhook:      ${cfg.dynamic_variables_webhook_url}`)

  if (DRY_RUN) return { skipped: false, dryRun: true }

  // Read first so pacing merges onto whatever voice is configured, rather than
  // replacing a voice someone deliberately chose in the portal.
  const currentBody = await telnyx(apiKey, "GET", `/ai/assistants/${assistantId}`)
  const current = currentBody?.data ?? currentBody
  const prior = current.interruption_settings ?? {}
  const priorPlan = prior.start_speaking_plan ?? {}

  // Refuse the sync rather than leave a bilingual brand mute in its second
  // language. An English-only voice does not fail — it reads Spanish text with
  // English phonemes, which is worse than an error because it sounds like the
  // feature works.
  const wantedVoice = brand.voice ?? current.voice_settings?.voice
  if (brand.secondLanguage && !voiceSpeaksMoreThanOneLanguage(wantedVoice)) {
    throw new Error(
      `${brand.label}: is bilingual but "${wantedVoice}" is not a known multilingual voice — ` +
        `it would read ${brand.secondLanguage} with English phonemes. See MULTILINGUAL_VOICE.`
    )
  }

  await telnyx(apiKey, "POST", `/ai/assistants/${assistantId}`, {
    ...cfg,
    insight_settings: { insight_group_id: groupId },
    transcription: transcriptionFor(brand, current.transcription),
    ...hangupToolUpdate(current.tools),
    telephony_settings: telephonySettingsFor(current.telephony_settings),
    voice_settings: {
      ...(current.voice_settings ?? {}),
      // A brand may declare its voice; otherwise the portal's choice stands, so
      // it can still be tuned by ear without a deploy.
      voice: wantedVoice,
      voice_speed: SPEECH.voice_speed,
      // A bilingual brand must not carry a language_boost pinned to one
      // language — Bucket Baddie's was "English" — or the TTS fights every
      // Spanish reply it is asked to speak. Neutral is the only safe value.
      ...(brand.secondLanguage ? { language_boost: null } : {}),
    },
    interruption_settings: {
      ...prior,
      start_speaking_plan: {
        ...priorPlan,
        wait_seconds: SPEECH.wait_seconds,
        transcription_endpointing_plan: {
          ...(priorPlan.transcription_endpointing_plan ?? {}),
          on_punctuation_seconds: SPEECH.on_punctuation_seconds,
          on_no_punctuation_seconds: SPEECH.on_no_punctuation_seconds,
          on_number_seconds: SPEECH.on_number_seconds,
        },
      },
    },
  })

  const body = await telnyx(apiKey, "GET", `/ai/assistants/${assistantId}`)
  const after = body?.data ?? body
  const checks = [
    ["instructions", after.instructions === cfg.instructions],
    ["names its own brand", (after.instructions ?? "").includes(brand.displayName)],
    ["greeting", after.greeting === cfg.greeting],
    ["webhook", after.dynamic_variables_webhook_url === cfg.dynamic_variables_webhook_url],
    ["insight group", after.insight_settings?.insight_group_id === groupId],
    ["voice", after.voice_settings?.voice === wantedVoice],
    ["speech rate", after.voice_settings?.voice_speed === SPEECH.voice_speed],
    [
      "waits before replying",
      after.interruption_settings?.start_speaking_plan?.wait_seconds === SPEECH.wait_seconds,
    ],
    [
      "waits mid phone number",
      after.interruption_settings?.start_speaking_plan?.transcription_endpointing_plan
        ?.on_number_seconds === SPEECH.on_number_seconds,
    ],
    ["model kept", Boolean(after.model)],
    ["can end a call", (after.tools ?? []).some((t) => t?.type === "hangup")],
    [
      "hangs up on a silent caller",
      after.telephony_settings?.user_idle_timeout_secs === USER_IDLE_TIMEOUT_SECS,
    ],
    [
      "still records calls",
      after.telephony_settings?.recording_settings?.enabled ===
        current.telephony_settings?.recording_settings?.enabled,
    ],
    ["stt model kept", after.transcription?.model === current.transcription?.model],
    [
      brand.secondLanguage ? "stt hears both languages" : "stt is English-only",
      after.transcription?.language === (brand.secondLanguage ? "multi" : "en"),
    ],
    // Only meaningful for a bilingual brand, but asserted for every brand so a
    // brand that LOSES its second language is checked back down to English
    // rather than quietly left in multi mode.
    ...(brand.secondLanguage
      ? [
          ["prompt carries the LANGUAGE section", (after.instructions ?? "").includes("LANGUAGE")],
          // Only a brand that opted into advertising its second language should
          // carry it in the greeting, so this is asserted BOTH ways. The version
          // this replaces fell back to `.includes(<one char>)` when no offer was
          // configured, which passes on any greeting at all and proves nothing.
          brand.secondLanguageGreeting
            ? [
                "greeting offers the second language",
                (after.greeting ?? "").includes(brand.secondLanguageGreeting),
              ]
            : ["greeting opens in English only", (after.greeting ?? "") === greetingFor(brand)],
          ["no language_boost fighting the second language", !after.voice_settings?.language_boost],
        ]
      : []),
    // The failure this whole change exists to prevent. Mirrors the guard in
    // bakeInstructions: another brand's rules or prices must not appear at
    // all, and its NAME may appear only inside this brand's location note —
    // Bucket Baddie's truck is findable only by naming the car wash it shares
    // a lot with.
    ...BRAND_PROMPTS.filter((b) => b.label !== brand.label).flatMap((other) => {
      const ins = after.instructions ?? ""
      const outsideLocation = brand.locationNote
        ? ins.replaceAll(brand.locationNote, "")
        : ins
      return [
        [`carries none of ${other.displayName}'s rules`, !ins.includes(other.rules)],
        [
          `carries none of ${other.displayName}'s prices`,
          !other.pricing || !ins.includes(other.pricing),
        ],
        [
          `names ${other.displayName} only for directions`,
          !outsideLocation.includes(other.displayName),
        ],
      ]
    }),
  ]
  for (const [name, ok] of checks) console.log(`  ${ok ? "✓" : "✗ FAILED"} ${name}`)
  if (checks.some(([, ok]) => !ok)) {
    throw new Error(`${brand.label}: assistant did not take the update`)
  }
  return { skipped: false }
}

async function main() {
  const env = loadEnv()
  const apiKey = env.TELNYX_API_KEY
  if (!apiKey) throw new Error("TELNYX_API_KEY must be set (.env.local)")

  const sharedBlock = extractInstructions(readFileSync(DOC, "utf8"))
  console.log(`shared block: ${sharedBlock.length} chars`)
  console.log(`variable defaults: ${JSON.stringify(DYNAMIC_VARIABLE_DEFAULTS)}`)

  // Bake every brand BEFORE sending anything. bakeInstructions throws on an
  // unresolved placeholder or a cross-brand mention, and it is far better to
  // fail with nothing sent than to leave one assistant updated and one not.
  for (const brand of BRAND_PROMPTS) bakeInstructions(sharedBlock, brand)

  const groupId = DRY_RUN ? "(dry-run)" : await ensureGroup(apiKey, await ensureInsight(apiKey))

  let synced = 0
  for (const brand of BRAND_PROMPTS) {
    const result = await syncBrand(apiKey, brand, sharedBlock, groupId, env)
    if (!result.skipped) synced++
  }

  console.log(DRY_RUN ? "\n--dry-run: nothing sent to Telnyx" : `\n${synced} assistant(s) updated.`)
}

// Only run when invoked directly, so extractInstructions stays unit-testable.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error("✖", err.message)
    process.exit(1)
  })
}
