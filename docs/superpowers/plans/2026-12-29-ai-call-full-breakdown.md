# AI calls: full caller breakdown in Slack - build plan

**Goal:** every AI call on The Launch Pad (TLP) and Bucket Baddie (BB) gives the attendant the caller's details, what is missing and what to do first.
**Spec:** `docs/superpowers/specs/2026-12-29-ai-call-full-breakdown-design.md`
**How:** the prompts ask, the Telnyx summary returns fixed fields, and `lib/slack.ts` displays them. No database change.

## Rules for every task
- Work on a new branch, `feat/ai-call-breakdown`, from `main` in its own worktree. Leave `feat/line-restricted-members` alone.
- Write the failing test first, then the change, then run `npx vitest run <file>` and commit. Do not run `npm run format`.
- The AI never says "cancelled", "refunded" or "fixed", and never asks for card details or a password.

## Task 1: Slack card (`lib/slack.ts`, `lib/slack.test.ts`)
- [ ] Extend `AICallSummary` with optional strings: `call_type`, `caller_name`, `callback_number`, `record_name`, `record_phone`, `account_email`, `license_plate`, `vehicle`, `order_number`, `ordered_from`, `order_items`, `order_time`, `problem`, `request_details`, `next_step`. (`record_*` is the name or phone on the account or order.)
- [ ] `call_type` is `cancellation`, `order_follow_up`, `message`, `question`, `sales` or `other`. Treat anything else as `other`.
- [ ] Add `missingDetails(summary: AICallSummary): string[]`, which works out "Not given" from blank fields:
  - cancellation: `record_name`, `record_phone`, `license_plate`, `vehicle`, `account_email`
  - order follow-up: `record_name`, `record_phone`, `order_number`, `ordered_from`, `order_items`, `order_time`, `problem`
  - message: `caller_name`, `callback_number`, `request_details`; all other types: none
- [ ] `buildAISummaryMessage` adds the call type to the header, then details, "Not given" and "Do first" above today's sections. A callback of `same as caller ID` shows the real caller number.
- [ ] Tests: a full cancellation; an order with no order number; a question with no "Not given"; an old five-field summary still displays; an unknown call type; special characters escaped; long details stay within Slack's limit.

## Task 2: Summary fields (`scripts/sync-tlp-assistant.mjs` and its test)
- [ ] Add the Task 1 fields to `INSIGHT_SCHEMA`, all listed in `required`, with `call_type` as an enum. Export the schema for testing.
- [ ] Extend `INSIGHT_INSTRUCTIONS`: blank if not said; use the caller's corrected version; copy plates, emails and numbers exactly; `next_step` is one action using only details from the call.
- [ ] Tests: `required` matches every property; the enum has exactly the six types; notes stay in English for Spanish calls.

## Task 3: What the AI asks (`scripts/brand-prompts.mjs`, `docs/ai-receptionist-instructions.md`, both script tests)
- [ ] TLP rules, new CANCELLING A MEMBERSHIP section: ask for full name, phone on the account, plate with make and model, then email. Say "I'll pass your cancellation request to the team." Promise no end date or refund, and do not ask why or try to keep them.
- [ ] BB rules, new FOLLOWING UP ON AN ORDER section: name, phone used, order number if they have it, where, what, when, and what is wrong. Never state an order's status.
- [ ] Shared TAKING A MESSAGE section: get the specifics, ask one question at a time, skip what was already said, read back phones, plates, emails and order numbers, and move on if the caller does not have something.
- [ ] Tests: each brand has only its own section; the exact cancellation sentence is present; the ban on card details is present. Update the doc's Slack notes.

## Task 4: Check and release
- [ ] Run `npm test`, `npm run typecheck`, `npm run lint` and `npm run sync:assistant -- --dry-run`. Get a code review of the whole branch, then open a PR.
- [ ] After you approve the merge and the app is deployed, back up both live assistants and the current summary settings. **Only then** run `npm run sync:assistant`, with your OK. It changes both live phone lines.
- [ ] You make three test calls: a TLP cancellation in English, one in Spanish, and a BB order follow-up. Compare each Slack card with its transcript.
- [ ] If a card or call is wrong, restore the backup. The new app still reads old summaries.

## Review focus (each needs a test or a test call)
- The caller hangs up halfway: show what we have and list the rest as not given.
- The caller corrects a plate or number: only the corrected one appears.
- The account is in someone else's name: caller name and account name are both shown.
- The caller asks about cancelling but does not want to: treat it as a question, not a cancellation.
- One call covers two things: use the one needing action as the type, and put the other in `request_details`.

## How I'd build it
I recommend doing the tasks myself in this session, with one independent review at the end, because the three code tasks share the same field names.
