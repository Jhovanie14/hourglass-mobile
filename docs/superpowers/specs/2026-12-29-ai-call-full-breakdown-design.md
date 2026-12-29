# AI calls: full caller breakdown in Slack

Date: 2026-12-29
Status: approved 2026-12-29
Brands: The Launch Pad (TLP) and Bucket Baddie (BB)

## Why

When a TLP caller wants to cancel a membership, or a BB caller is following up
on an order, the Slack note gives a reason and little else. The attendant cannot
find the member or the order, so they have to call back just to ask who it is.

The attendant should know who called, what they need and what to do before
ringing them.

## Goals

- The AI asks for the details that identify the account or order.
- Slack shows them in the same place on every call.
- Anything the caller did not give is shown as not given, never guessed.

## Non-goals

- The AI cancelling memberships, or looking up members or orders during a call.
- A form for calls answered by human agents. Possible follow-up.
- Changes to the TLP or BB websites.

## Must not happen

- The AI says a membership is cancelled, or an order is fixed or refunded.
- The AI asks for card details or a password.
- An invented or half-heard detail is presented as fact.
- A frustrated caller is interrogated. If they do not have a detail or do not
  want to give it, the AI moves on.

## What the AI collects

One question at a time, skipping anything already said. Phone numbers, plates,
emails and order numbers are read back for confirmation.

| Call type | Details |
|---|---|
| TLP cancellation | full name on the account; phone on the account; license plate, make and model; email on the account |
| BB order follow-up | name on the order; phone used; order number if they have one; where they ordered; what they ordered; when; what is wrong |
| Any other message | name; callback number; the specifics of the request |

- TLP fields were chosen by the client. They match the TLP admin member search:
  name, email, phone or plate.
- The BB order number is optional. Website orders are stored with the customer's
  phone number, per `docs/bucketbaddie-ai-discovery.md` §7.
- Cancellation wording: "I'll pass your cancellation request to the team." TLP's
  terms (§5.2c) name the app and in person as the ways to cancel AutoPay, with
  30 days' notice. The AI does not promise a cancellation date or a refund.
- If the caller volunteers a reason for cancelling, it goes in the note. The AI
  does not ask for it or try to talk them out of leaving.

## What Slack shows

- Header: brand and call type (cancellation request, order follow-up, message,
  question, sales call, other).
- Caller ID and duration, as today.
- The details for that call type, one per line.
- "Not given": the expected details that are blank. Code works this out from the
  empty fields; the model does not decide it.
- "Do first": one concrete next step, using only details from the call.
- Why they called, what the AI did, outcome, what we're missing, and at risk
  stay as they are.

General questions and sales calls do not get a "Not given" list, since there is
nobody to call back.

If the caller says to use the number they are calling from, the card shows the
caller ID as the callback number.

## Approaches

1. **Fixed fields per call type. Picked by the client.** Consistent, and missing
   details are obvious. Needs prompt, summary and Slack changes together.
2. **Ask the AI for longer summaries.** Fastest, but the format drifts and
   missing details are easy to overlook.
3. **Live account and order lookup.** Most accurate, but needs both websites
   connected and callers verified. Can be added on top of option 1 later.

## What changes

- `scripts/brand-prompts.mjs`: a cancellation section in the TLP rules, and an
  order follow-up section in the BB rules.
- `docs/ai-receptionist-instructions.md` §1: the shared message-taking rules.
  The Slack notes in the docs are updated to match.
- `scripts/sync-tlp-assistant.mjs`: new summary fields and instructions. Every
  field is always returned, and is blank when the caller did not say it.
- `lib/slack.ts`: read and display the new fields.
- Tests beside each of these.

No database change. The transcript and dashboard are unchanged.

## Rollout

1. Deploy the app first. It must accept both old and new summaries.
2. Run `npm run sync:assistant` to update the live assistants.
3. Make one test call per brand: a TLP cancellation and a BB order follow-up.
   Compare the Slack card with the transcript.

## Things to know

- Names, emails and plates will be visible to everyone in the Slack channel.
- If a caller hangs up early, the card shows what was collected and lists the
  rest as not given.
- If Telnyx produces no summary for a call, there is still no Slack post. That
  is today's behaviour and is not changed here.
- Speech recognition can still mishear a plate or email. Reading it back reduces
  this but does not remove it.

## Left to the builder

Field names, exact prompt wording, and Slack layout details.
