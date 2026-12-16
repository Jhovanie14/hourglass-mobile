# Line-Restricted Members — Design Spec

**Date:** 2026-12-15
**Status:** Draft for review
**Author:** Jhovanie + Claude
**Repos:** `hourglass-mobile` (web app, extension panel, API, webhooks) and
`hourglass-app` (Expo mobile app). Both share one Supabase project and the web
repo's API.

## Problem

A new staff member is joining at The Launch Pad (TLP) store. They will answer
TLP customers about concerns and bookings. They must work the TLP line only:
other brands' calls must not ring them, and they must not see other brands'
calls or voicemails.

Today there is no per-member line concept. Every online member rings for every
line, every caller-ID is offered to everyone, and every data table's row rule
is "any signed-in member sees everything".

## Goals

- An admin can restrict a member to one or more lines.
- For a restricted member, on web, extension and mobile:
  - only inbound calls on their lines ring them, including AI-receptionist
    transfers;
  - only their lines are offered as outbound caller ID and as the "from" line
    for texts;
  - they see only their lines' calls, voicemails, transcripts, conversations,
    messages, contacts and notifications;
  - text push notifications arrive only for their lines.
- Unrestricted members and admins behave exactly as today.
- Restricting the next store's staff is a settings change, not a code change.

## Non-goals

- Teams or groups. One staff member does not justify them; the table below can
  grow into that later.
- A server-side block on outbound calls from a disallowed line (see U1). The
  first version hides other lines; it does not reject a tampered client.
- A role-editing screen. Roles stay managed in the Supabase dashboard.
- Per-member read state on notifications (`is_read` stays shared, as today).
- Changes to Slack summaries or the Jades feed. Both are server-to-server.

## Anti-goals

- Any change in what the three existing members see or receive.
- A restriction a member can lift themselves.
- A rollout that cannot be undone quickly.

## Verified facts (2026-12-15, read-only checks on the live project)

- 4 lines, 3 profiles. All listed tables have RLS enabled.
- `calls`, `conversations`, `messages`, `contacts` carry `phone_number_id`.
  `voicemails` and `call_transcript_segments` carry `call_id`.
  `notifications` has `type` + `reference_id` (a call id for `missed_call` and
  `voicemail`, a conversation id for `unread_message`) and no line column.
- SELECT policies on `calls`, `voicemails`, `call_transcript_segments`,
  `conversations`, `messages`, `contacts`, `notifications`, `phone_numbers`
  are all `using (true)` for `authenticated`.
- `call_dispositions` (notes, follow-ups) is already private per member
  (`agent_id = auth.uid()`). No change needed.
- `agent_devices`, `agent_sip_credentials`, `agent_presence`,
  `call_agent_legs` have no member-facing policies: server-only.
- `public.is_admin()` exists and is used by existing policies.
- **Existing hole:** public sign-up is enabled and the new-user trigger trusts
  the role in sign-up metadata (see D1). No code in either repo writes to
  `profiles`.
- Inbound ringing has one choke point, `getOnlineReachableAgents`
  (`lib/telnyx/ring-all.ts`), called from the voice webhook and from
  `lib/telnyx/ai-variables.ts` (AI transfer targets).
- Caller-ID options for web, extension and mobile all come from
  `GET /api/calls/phone-numbers`.
- The mobile app reads `calls`, `conversations`, `messages`, `voicemails`,
  `contacts` directly through Supabase with the member's session, and
  subscribes to realtime on `conversations`, `messages`, `voicemails`.

## Approaches considered

**A. Enforce in the database (chosen).** A small restrictions table, restrictive
RLS policies layered on the existing ones, and one server helper for the paths
that have no signed-in user. Mobile and realtime inherit the rule with no code.
Trade-off: SQL that must be right, run by hand because this repo keeps no
migrations.

**B. Filter in app code only.** A line filter on every query in both apps. No
SQL, but dozens of call sites, any miss is a leak, the mobile app cannot be
truly locked down, and it needs a mobile release.

**C. Teams.** Lines and members belong to teams. Cleaner at many stores and
many staff; more screens and concepts than needed now.

A was chosen because it is the only one that enforces rather than hides, and
because restrictive policies make it additive and reversible.

## Design

### D1. Turn off public sign-up first

Verified 2026-12-15:

- Role changes on an existing profile are **already blocked** by the
  `on_profile_update` trigger (`handle_profile_update`), which raises unless
  `is_admin()`. The UPDATE grant on `profiles.role` is therefore not a hole by
  itself, and no column-grant change is needed. `is_admin()` reads
  `profiles.role` (U2).
- `handle_new_user` copies `raw_user_meta_data->>'role'` into `profiles.role`
  when an auth user is created, and the project's auth settings report
  `disable_signup: false`. So anyone holding the public key can sign up with
  `role: 'admin'` in their metadata and, after confirming their email, be an
  admin. Even without that, any self-signed-up account is `authenticated` and
  can read every table.

Fix: in the Supabase dashboard, Authentication → Sign In / Providers, turn off
"Allow new users to sign up". Invites go through the admin API and keep
working; the builder confirms this with a test invite. This is a dashboard
setting, not SQL, and it is step one of the rollout. It should not wait for
the rest of this feature.

### D2. Storage: `line_restrictions`

```sql
create table public.line_restrictions (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  phone_number_ids uuid[] not null check (cardinality(phone_number_ids) > 0),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users(id)
);
alter table public.line_restrictions enable row level security;
```

- **No row = unrestricted.** A row = restricted to exactly those lines.
- Members may read their own row; admins may read all. Nobody writes through
  RLS: writes go through an admin-checked server action using the admin client.
- Kept off `profiles` on purpose: members may update their own profile row.
- A deleted line may linger in an array. It is harmless: it matches nothing.

### D3. Two SQL functions

- `public.is_line_restricted()` → true when the caller has a row.
- `public.line_allowed(line uuid)` → true when the caller has no row, or
  `line` is in their array. A null `line` is allowed only for unrestricted
  callers.

Both `stable`, `security definer`, `set search_path = ''`, keyed on
`auth.uid()`, execute granted to `authenticated`.

### D4. Restrictive policies

Existing policies are not touched. One `as restrictive` policy is added per
table, `for all to authenticated`, with the same expression as `using` and
`with check`:

| Table | Expression |
|---|---|
| `phone_numbers` | `not is_line_restricted() or line_allowed(id)` |
| `calls`, `conversations`, `contacts` | `not is_line_restricted() or line_allowed(phone_number_id)` |
| `messages` | as `calls`; its `with check` also requires the message's conversation to be on the same line (added after review: otherwise a restricted member could write into another line's thread) |
| `voicemails`, `call_transcript_segments` | `not is_line_restricted() or exists (select 1 from calls c where c.id = call_id)` |
| `notifications` | `not is_line_restricted() or` the linked call (types `missed_call`, `voicemail`) or conversation (type `unread_message`) is visible; unknown types are hidden from restricted members |

Every expression starts with `not (select is_line_restricted())`, which Postgres
evaluates once per statement, so unrestricted members do not pay a function call
per row (added after review). `sendMessageWithClient` makes the same
conversation-on-the-same-line check in code, for every caller.

The child-table subqueries run with the caller's rights, so they inherit the
`calls` / `conversations` rule. Because the policy covers writes too, a
restricted member cannot insert a message or conversation on another line.

Known caveat: Supabase realtime does not apply RLS to DELETE events, which
carry only the primary key. A restricted client may learn that some row id was
deleted. Accepted.

### D5. Server helper for paths with no signed-in user

New module `lib/line-access.ts` (pure logic separated from the query, matching
the other `lib/` modules, unit tested):

- `getAllowedLineIds(admin, userId)` → `string[] | null` (`null` =
  unrestricted).
- `isLineAllowed(allowed, lineId)`.
- `getUsersBlockedFromLine(admin, lineId)` → user ids whose row excludes the
  line. Used to filter sets of agents or devices in one query.

### D6. Ringing and AI transfer

`getOnlineReachableAgents(admin, now, lineId)` drops agents blocked from
`lineId`.

- Voice webhook, inbound: passes the matched `phone_numbers.id`. If the only
  online members are blocked from the line, the existing "no agents" path runs
  (AI receptionist or voicemail). No new branch.
- `ai-variables.ts`: resolves its brand label to a line id with the same
  normalisation it already uses for labels. **If the line cannot be resolved,
  only unrestricted agents are offered.** Failing toward "nobody restricted"
  is the safe direction.

Mobile incoming-call pushes are produced by Telnyx when we dial the agent's
SIP leg, so they are covered by this filter.

### D7. Text push

`sendSmsPushToAgents` takes the line id and skips devices whose `user_id` is
blocked from that line.

### D8. API routes and server actions that use the admin client

Rule: resolve the line of the thing being read or written, then check it
against the requester's allowed lines. A disallowed row answers 404, the same
as a missing one.

| Path | Change |
|---|---|
| `GET /api/calls/phone-numbers` | return only allowed lines |
| `GET /api/calls/recent` | return only allowed lines' calls |
| `POST /api/contacts` | reject a disallowed `phoneNumberId` |
| `POST /api/messages/send`, `POST /api/messages/conversations` | reject a disallowed line |
| `GET /api/voicemails/[id]/audio`, `DELETE /api/voicemails/[id]` | check the parent call's line |
| `app/dashboard/conversations/actions.ts` (`sendMessage`, `getOrCreateConversation`, `resendMessage`) | reject a disallowed line |

Routes and pages that already use the member-scoped client are covered by D4.
The builder audits every `createAdminClient()` call reachable from a member
request and applies the rule; SMS opt-out actions are global by phone number
and stay as they are.

### D9. Admin screen

New admin-only page `Settings → Members` beside `Settings → Phone numbers`,
following that page's structure (server page + `actions.ts`).

```
Members
────────────────────────────────────────────────────
Jane Admin        admin    All lines
Sam Agent         member   All lines            [Edit]
TLP Staff         member   The Launch Pad       [Edit]

Edit: ( ) All lines
      (•) Only these lines:  [x] The Launch Pad  [ ] Bucket Baddie  [ ] …
```

- Admins cannot be restricted (enforced in the action, not only the UI).
- "Only these lines" needs at least one line.
- Saving "All lines" deletes the row.

**Restrict at invite time (Claude's call).** "No row = unrestricted" would let
a new member see everything if they accept the invite before an admin saves
their restriction. So the invite form gets the same line choice, and
`inviteUser` writes the `line_restrictions` row as soon as
`inviteUserByEmail` returns the new user id. The table references
`auth.users`, so this works before any `profiles` row exists. The Members page
must also list invited-but-not-yet-accepted users; if `profiles` rows are only
created on acceptance, list from `auth.admin.listUsers` and join `profiles`.

### D10. Outbound caller ID

Covered by D4 and D8: a restricted member's clients only ever receive their
allowed lines. No hard block in this version (U1).

### D11. Mobile app (`hourglass-app`) and extension

Expected: **no code change and no release.** The builder verifies, as a
restricted test user, that the dialer and compose line pickers, the messages
line filter, recent calls, voicemails and contact screens behave with a single
line and with empty lists. Any fix found there is in scope.

The extension panel is served from the web deploy, so no Chrome Store
repackage is expected.

### D12. Make the voicemail bucket server-only

```sql
drop policy "Authenticated can read voicemail objects" on storage.objects;
```

Audio keeps working because clients already fetch it through
`GET /api/voicemails/[id]/audio`, which signs a short-lived URL server-side
(and gains the line check in D8). The undo script recreates the policy. The
builder confirms the AI call recordings are written to a bucket with no
member-facing policy, and that no still-installed older mobile build reads the
bucket directly.

## Rollout

SQL lives in `docs/` and is run in the Supabase SQL editor, per repo
convention: `docs/line-restrictions.sql` and `docs/line-restrictions-undo.sql`.

1. Apply D1 (turn off public sign-up). Confirm in Authentication → Users that
   every account is someone expected, and that the admins are the right people.
2. Run D2–D4 and D12. With no restriction rows, nothing changes for anyone.
3. Deploy the web app (D5–D9). The code tolerates an empty table.
4. Invite a throwaway account, restrict it to TLP, and run the checklist below
   on web, extension and mobile.
5. Invite the real staff member and restrict them.

Undo: delete the restriction rows (instant, per member), or run the undo
script to drop the added policies, functions and table.

## Testing

- Unit (vitest): `line-access` helpers; `getOnlineReachableAgents` with a line;
  AI variables with resolved and unresolved lines; push device filtering; each
  changed route for allowed, disallowed and unrestricted callers.
- SQL verification block in `docs/line-restrictions.sql`: as the restricted
  test user, counts per table match the TLP-only counts; an insert on another
  line fails; as an unrestricted user, counts are unchanged.
- Manual checklist as the restricted test account: a TLP call rings; another
  brand's call does not; AI transfer on another brand does not reach them;
  caller-ID list shows only TLP; calls, voicemails, conversations, contacts,
  notification bell and dashboard stats show only TLP; a text to another line
  produces no push; an existing member sees no difference.

## Unknowns

- **U1. Can the webhook identify who placed an outbound call?** Our
  `call.initiated` handling records nothing that names the agent. Spike: on
  one live outbound call, log the full payload. If the agent's SIP username or
  credential is present, a follow-up can hang up calls from a disallowed line.
  Not a blocker for this version.

- **U2. What does `is_admin()` read, and is role ever synced from auth user
  metadata?** `inviteUser` passes the role as user metadata
  (`data: { role }`), and a member can rewrite their own metadata with
  `supabase.auth.updateUser`. Triggers read 2026-12-15: role is copied from
  metadata on user creation only, never re-synced. **Resolved 2026-12-15:**
  `is_admin()` reads `public.profiles.role` for `auth.uid()`, not the JWT, so
  editing one's own metadata after creation changes nothing. With D1 applied,
  the only way to become admin is an admin-sent invite or the dashboard.
- **U3. Storage bucket policies — resolved 2026-12-15.** The only storage
  policy is "Authenticated can read voicemail objects" (`SELECT` on bucket
  `voicemails` for `authenticated`). It lets any member list and download
  every voicemail file with their own session, bypassing D4 and D8. No code in
  either repo reads storage from a client: every read, signed URL and delete
  goes through the server with the admin client. See D12.

## Left to the builder

- Exact SQL text, policy names, and the cast for `notifications.reference_id`.
- Whether D8 checks use the helper or a member-scoped lookup, per route.
- Component structure and copy for the Members page.
- Test file layout.
