# Line-Restricted Members Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can limit a member to specific phone lines so that only those lines ring them, are offered as caller ID, and are visible to them, on web, extension and mobile.

**Architecture:** A `line_restrictions` table (no row = unrestricted) plus restrictive RLS policies layered on the existing ones enforce visibility for every member-scoped read, including the mobile app's direct Supabase reads and realtime. One server module, `lib/line-access.ts`, applies the same rule on paths that use the admin client: ring-all, AI transfer targets, text push, and six API routes. An admin Members page and the invite form write the restriction.

**Tech Stack:** Next.js 16.2.6 App Router, Supabase (Postgres RLS, `@supabase/supabase-js`), Telnyx, firebase-admin, vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-line-restricted-members-design.md`

## Global Constraints

- `AGENTS.md`: this Next.js has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing any route, page or server action.
- No migrations in this repo. SQL lives in `docs/` and is run by a human in the Supabase SQL editor. Never run SQL against the live project from a task.
- No row in `line_restrictions` = unrestricted. A row = restricted to exactly `phone_number_ids`. An unknown line (`null`) is allowed only for unrestricted users.
- Existing RLS policies are not edited or dropped. Only `as restrictive` policies are added (plus the one storage policy drop in D12).
- A disallowed row answers exactly like a missing one: HTTP 404, same body.
- Behaviour for unrestricted members and admins must not change. Every changed function keeps its existing tests green.
- Do not modify `lib/telnyx/agent-credentials.*` or `docs/telephony-credentials-migration.md`.
- No change to `hourglass-app` unless Task 7's checklist finds a defect.
- Work on a branch `feat/line-restricted-members` off `main`. Commit the spec and this plan first.
- Test command: `npx vitest run <path>`. Before each commit: `npm run typecheck` and `npm run lint`.

## Review Focus

1. **Allowed line, foreign conversation.** A restricted member calls `POST /api/messages/send` with their own `phoneNumberId` and another line's `conversationId`. Expected: 404, nothing sent. (Task 5)
2. **Invite succeeds, restriction write fails.** Expected: the invited user is deleted and the admin sees an error; a user is never left unrestricted by accident. (Task 6)
3. **Restriction lookup errors during an inbound call.** Expected: `getOnlineReachableAgents` throws as it does for its other reads; text push sends nothing and does not throw. Never "ring everyone" on error. (Tasks 3, 4)
4. **Restricted member whose only line is inactive or deleted.** Expected: empty caller-ID list and empty call list, HTTP 200, no crash. (Task 5)
5. **Restricted member's contact names.** `GET /api/calls/recent` merges saved names; names saved under other lines must not appear. (Task 5)

---

## File Structure

| File | Responsibility |
|---|---|
| `docs/line-restrictions.sql` (new) | Table, functions, restrictive policies, storage policy drop, verification block |
| `docs/line-restrictions-undo.sql` (new) | Exact reverse |
| `lib/line-access.ts` (new) + `.test.ts` | The line rule for admin-client paths: pure predicates and two small queries |
| `lib/telnyx/ring-all.ts` | `getOnlineReachableAgents` takes a line |
| `app/api/webhooks/telnyx/voice/route.ts`, `lib/telnyx/ai-variables.ts` | Pass the line |
| `lib/push.ts`, `app/api/webhooks/telnyx/message/route.ts` | Push only to devices allowed on the line |
| Six routes under `app/api/` | Line check |
| `app/dashboard/settings/members/` (new), `components/settings/members-table.tsx` (new), `components/sidebar-nav.tsx` | Admin screen |
| `app/dashboard/actions.ts`, `app/dashboard/invite/` | Restrict at invite time |

---

### Task 1: SQL scripts

**Files:**
- Create: `docs/line-restrictions.sql`
- Create: `docs/line-restrictions-undo.sql`

**Interfaces:**
- Produces: table `public.line_restrictions(user_id uuid pk, phone_number_ids uuid[] not null, updated_at timestamptz, updated_by uuid)`; functions `public.is_line_restricted() returns boolean`, `public.line_allowed(line uuid) returns boolean`.

- [ ] **Step 1: Write `docs/line-restrictions.sql`** with a header comment (purpose, "run in Supabase SQL editor", link to the spec) and these sections in order. Every statement must be re-runnable (`if not exists`, `create or replace`, `drop policy if exists` before `create policy`).

```sql
-- 1. Table
create table if not exists public.line_restrictions (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  phone_number_ids uuid[] not null check (cardinality(phone_number_ids) > 0),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users(id)
);
alter table public.line_restrictions enable row level security;
revoke all on public.line_restrictions from anon, authenticated;
grant select on public.line_restrictions to authenticated;

drop policy if exists "Members read own restriction, admins read all" on public.line_restrictions;
create policy "Members read own restriction, admins read all"
  on public.line_restrictions for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
-- No insert/update/delete policy: writes go through the server's admin client.

-- 2. Functions
create or replace function public.is_line_restricted() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.line_restrictions r where r.user_id = (select auth.uid())
  );
$$;

-- A null line must be FALSE for a restricted caller, so this is two EXISTS
-- tests, not coalesce(line = any(...), true): null = any(...) is null.
create or replace function public.line_allowed(line uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (
           select 1 from public.line_restrictions r where r.user_id = (select auth.uid()))
      or exists (
           select 1 from public.line_restrictions r
            where r.user_id = (select auth.uid()) and line = any (r.phone_number_ids));
$$;

revoke all on function public.is_line_restricted() from public, anon;
revoke all on function public.line_allowed(uuid) from public, anon;
grant execute on function public.is_line_restricted() to authenticated;
grant execute on function public.line_allowed(uuid) to authenticated;
```

Section 3, restrictive policies. All are named `"Line restriction"`, `as restrictive for all to authenticated`, with the same expression in `using` and `with check`:

| Table | Expression |
|---|---|
| `public.phone_numbers` | `public.line_allowed(id)` |
| `public.calls`, `public.conversations`, `public.messages`, `public.contacts` | `public.line_allowed(phone_number_id)` |
| `public.voicemails`, `public.call_transcript_segments` | `not (select public.is_line_restricted()) or exists (select 1 from public.calls c where c.id = call_id)` |
| `public.notifications` | below |

```sql
not (select public.is_line_restricted())
or (type in ('missed_call', 'voicemail')
    and exists (select 1 from public.calls c where c.id::text = reference_id::text))
or (type = 'unread_message'
    and exists (select 1 from public.conversations v where v.id::text = reference_id::text))
```

Section 4, storage (spec D12):

```sql
drop policy if exists "Authenticated can read voicemail objects" on storage.objects;
```

Section 5, a commented verification block the human runs with a real restricted user id and line id substituted:

```sql
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<RESTRICTED_USER_UUID>","role":"authenticated"}';
--   select 'calls' t, count(*) from public.calls
--   union all select 'calls on other lines', count(*) from public.calls where phone_number_id <> '<LINE_UUID>'  -- expect 0
--   union all select 'voicemails', count(*) from public.voicemails
--   union all select 'conversations', count(*) from public.conversations
--   union all select 'messages', count(*) from public.messages
--   union all select 'notifications', count(*) from public.notifications
--   union all select 'phone_numbers', count(*) from public.phone_numbers;        -- expect 1
--   insert into public.conversations (phone_number_id, contact_number)
--     values ('<OTHER_LINE_UUID>', '+15550000000');                              -- expect RLS error
-- rollback;
```

- [ ] **Step 2: Write `docs/line-restrictions-undo.sql`**: drop every `"Line restriction"` policy, recreate the storage policy exactly (`for select to authenticated using (bucket_id = 'voicemails')`), drop both functions, drop the table. Re-runnable.

- [ ] **Step 3: Self-check the SQL by reading.** Confirm: every policy in the table above appears once in each file; no existing policy name appears in a `drop` except the storage one; `line_allowed(null)` is false for a restricted user by tracing the two `exists`.

- [ ] **Step 4: Commit**

```bash
git add docs/line-restrictions.sql docs/line-restrictions-undo.sql
git commit -m "feat(lines): SQL for per-member line restrictions"
```

---

### Task 2: `lib/line-access.ts`

**Files:**
- Create: `lib/line-access.ts`
- Test: `lib/line-access.test.ts`

**Interfaces:**
- Produces:

```ts
export type Db = SupabaseClient<any, any, any>
export type RestrictionRow = { user_id: string; phone_number_ids: string[] }
/** null = unrestricted */
export type AllowedLines = string[] | null

export function isLineAllowed(allowed: AllowedLines, lineId: string | null | undefined): boolean
export function blockedUserIds(rows: RestrictionRow[], lineId: string | null): Set<string>
export async function getAllowedLineIds(admin: Db, userId: string): Promise<AllowedLines>
export async function getUsersBlockedFromLine(admin: Db, lineId: string | null): Promise<Set<string>>
export function validateRestriction(input: {
  targetRole: string | null
  lineIds: string[] | null          // null = "All lines"
  knownLineIds: string[]
}): { ok: true } | { ok: false; error: string }
```

- [ ] **Step 1: Write failing tests** in `lib/line-access.test.ts`:

```ts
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
  it("accepts All lines for anyone", () =>
    expect(validateRestriction({ targetRole: "admin", lineIds: null, knownLineIds: known })).toEqual({ ok: true }))
  it("rejects restricting an admin", () =>
    expect(validateRestriction({ targetRole: "admin", lineIds: ["L1"], knownLineIds: known }).ok).toBe(false))
  it("rejects an empty selection", () =>
    expect(validateRestriction({ targetRole: "agent", lineIds: [], knownLineIds: known }).ok).toBe(false))
  it("rejects a line that does not exist", () =>
    expect(validateRestriction({ targetRole: "agent", lineIds: ["nope"], knownLineIds: known }).ok).toBe(false))
  it("accepts known lines for an agent", () =>
    expect(validateRestriction({ targetRole: "agent", lineIds: ["L1"], knownLineIds: known })).toEqual({ ok: true }))
})
```

Plus, with a hand-rolled `from()` mock in the style of `lib/telnyx/ring-all.test.ts`:
- `getAllowedLineIds` returns `null` when `maybeSingle` yields no row, the array when it yields one, and throws when the read errors.
- `getUsersBlockedFromLine` returns `blockedUserIds` of the rows read, and throws when the read errors.

- [ ] **Step 2: Run** `npx vitest run lib/line-access.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** Queries: `getAllowedLineIds` is `from("line_restrictions").select("phone_number_ids").eq("user_id", userId).maybeSingle()`; `getUsersBlockedFromLine` is `from("line_restrictions").select("user_id, phone_number_ids")` (the table is tiny; filter in JS with `blockedUserIds`). Both `throw error` on a read error. No module-scope env or SDK access.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(lines): server-side line access rule`.

---

### Task 3: Ringing and AI transfer respect the line

**Files:**
- Modify: `lib/telnyx/ring-all.ts` (`getOnlineReachableAgents`)
- Modify: `lib/telnyx/ring-all.test.ts`
- Modify: `app/api/webhooks/telnyx/voice/route.ts:235`
- Modify: `lib/telnyx/ai-variables.ts:115-118`
- Modify: `app/api/webhooks/telnyx/ai/variables/route.test.ts`, `app/api/webhooks/telnyx/ai/variables/[brand]/route.test.ts`

**Interfaces:**
- Consumes: `getUsersBlockedFromLine(admin, lineId)` from Task 2.
- Produces: `getOnlineReachableAgents(admin: Admin, lineId: string | null, now: Date = new Date()): Promise<ReachableAgent[]>`. `lineId` is required; `null` means "line unknown" and yields unrestricted agents only.

- [ ] **Step 1: Update and add tests** in `ring-all.test.ts`. Extend `makeAdmin` with `restrictions?: { user_id: string; phone_number_ids: string[] }[]` and `errors.restrictions`, served for `from("line_restrictions").select(...)`. Update the existing `getOnlineReachableAgents(admin.client, new Date())` calls to `(admin.client, "L1", new Date())`. Add:

```ts
it("drops an agent restricted to another line", async () => {
  const admin = makeAdmin({
    online: [{ user_id: "a" }, { user_id: "tlp" }],
    creds: [{ user_id: "a", sip_username: "A" }, { user_id: "tlp", sip_username: "T" }],
    restrictions: [{ user_id: "tlp", phone_number_ids: ["L1"] }],
  })
  expect(await getOnlineReachableAgents(admin.client, "L2", new Date()))
    .toEqual([{ userId: "a", sipUsername: "A" }])
  expect(await getOnlineReachableAgents(admin.client, "L1", new Date())).toHaveLength(2)
})
it("offers only unrestricted agents when the line is unknown", async () => {
  // same fixture, lineId null → only "a"
})
it("throws when the restriction read errors", async () => {
  // errors.restrictions set → rejects; never returns the unfiltered list
})
```

- [ ] **Step 2: Run** `npx vitest run lib/telnyx/ring-all.test.ts`. Expected: FAIL on the new signature.

- [ ] **Step 3: Implement** in `ring-all.ts`: read the blocked set alongside presence and devices in the existing `Promise.all`, and remove blocked ids from `reachableIds` before the credential query. Keep the early `return []` when nobody is reachable.

- [ ] **Step 4: Update call sites.**
  - `voice/route.ts:235`: `getOnlineReachableAgents(supabase, phoneNumber.id)`.
  - `ai-variables.ts`: before the presence read, resolve the brand `label` to a line id: read `phone_numbers` (`id, label`, `is_active = true`) and pick the single row whose `normalizeLabel(row.label) === normalizeLabel(label)`; zero or several matches, or a null label, give `null`. Pass that to `getOnlineReachableAgents`. Put the resolver in `lib/line-access.ts` as `resolveLineIdForLabel(admin: Db, label: string | null): Promise<string | null>` with tests for one match, no match, two matches, null label. A resolver error falls into the existing `catch` (fail-safe variables).

- [ ] **Step 5: Fix the two AI variables route tests** so their `getOnlineReachableAgents` mock expectations include the line argument, and add one case each asserting the line id passed for a known brand and `null` for an unknown one.

- [ ] **Step 6: Run** `npx vitest run lib/telnyx app/api/webhooks/telnyx lib/line-access.test.ts`. Expected: PASS.

- [ ] **Step 7: Commit** `feat(lines): only ring and transfer to members allowed on the line`.

---

### Task 4: Text push respects the line

**Files:**
- Modify: `lib/push.ts`, `lib/push.test.ts`
- Modify: `app/api/webhooks/telnyx/message/route.ts:222`

**Interfaces:**
- Consumes: `getUsersBlockedFromLine` from Task 2.
- Produces: `SmsPushInput` gains `phoneNumberId: string`; new pure export `tokensForLine(devices: { fcm_token: string; user_id: string }[], blocked: Set<string>): string[]`.

- [ ] **Step 1: Write failing tests** in `push.test.ts`:

```ts
describe("tokensForLine", () => {
  const devices = [
    { fcm_token: "t1", user_id: "a" },
    { fcm_token: "t2", user_id: "tlp" },
    { fcm_token: "t3", user_id: "tlp" },
  ]
  it("keeps every token when nobody is blocked", () =>
    expect(tokensForLine(devices, new Set())).toEqual(["t1", "t2", "t3"]))
  it("drops all devices of a blocked user", () =>
    expect(tokensForLine(devices, new Set(["tlp"]))).toEqual(["t1"]))
})
```

- [ ] **Step 2: Run** `npx vitest run lib/push.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** `sendSmsPushToAgents` selects `fcm_token, user_id`, reads the blocked set inside its existing `try`, and sends to `tokensForLine(...)`. A failed restriction read is caught by that `try`: nothing is sent, nothing is thrown. Stale-token cleanup keeps working on the filtered list.

- [ ] **Step 4: Update the webhook call** to pass `phoneNumberId: phoneNumber.id`.

- [ ] **Step 5: Run** `npx vitest run lib/push.test.ts app/api/webhooks/telnyx/message`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(lines): text push only reaches members allowed on the line`.

---

### Task 5: API routes check the line

**Files:**
- Modify: `app/api/calls/phone-numbers/route.ts`
- Modify: `app/api/calls/recent/route.ts`
- Modify: `app/api/contacts/route.ts` (+ existing `route.test.ts`)
- Modify: `app/api/messages/send/route.ts`
- Modify: `app/api/messages/conversations/route.ts`
- Modify: `app/api/voicemails/[id]/audio/route.ts` (+ existing `route.test.ts`)
- Modify: `app/api/voicemails/[id]/route.ts` (+ existing `route.test.ts`)
- Create tests where none exist: `app/api/calls/phone-numbers/route.test.ts`, `app/api/calls/recent/route.test.ts`, `app/api/messages/send/route.test.ts`, `app/api/messages/conversations/route.test.ts`

**Interfaces:**
- Consumes: `getAllowedLineIds`, `isLineAllowed` from Task 2; `getRequestUserId` from `lib/auth.ts`.

Behaviour per route. "Allowed" means `isLineAllowed(await getAllowedLineIds(admin, userId), lineId)`.

| Route | Rule |
|---|---|
| `GET phone-numbers` | Switch `isRequestAuthenticated` → `getRequestUserId`. When restricted, add `.in("id", allowed)`. |
| `GET recent` | Same auth switch. When restricted, `.in("phone_number_id", allowed)` on the `calls` query **and** on the `contacts` name lookup. |
| `POST contacts` | `phoneNumberId` not allowed → 404 `{ error: "Not found" }`. |
| `POST messages/conversations` | `phoneNumberId` not allowed → 404. |
| `POST messages/send` | `phoneNumberId` not allowed → 404. Then read the conversation's `phone_number_id`; missing or different from `phoneNumberId` → 404. This second check applies to every caller. |
| `GET voicemails/[id]/audio`, `DELETE voicemails/[id]` | Select `calls(phone_number_id)` with the voicemail; parent call's line not allowed → the existing 404 `{ error: "Not found" }`. |

Do not touch `app/dashboard/conversations/actions.ts`: `sendMessage`, `getOrCreateConversation`, `resendMessage` and the deletes use the member-scoped client, so the Task 1 policies cover them. `setContactOptOut` is global by phone number and stays.

- [ ] **Step 1: Write failing tests.** For each route, three cases using the mocking style of `app/api/voicemails/[id]/route.test.ts` (mock `@/lib/auth`, `@/lib/admin`, and `@/lib/line-access`' `getAllowedLineIds`):
  - unrestricted (`null`) → today's response, unchanged;
  - restricted and allowed → today's response;
  - restricted and not allowed → 404, and the write/sign/send function was **not** called.

  Plus the Review Focus cases:
  - `messages/send`: allowed `phoneNumberId`, conversation on another line → 404, `sendMessageWithClient` not called.
  - `phone-numbers` and `recent`: `getAllowedLineIds` returns `["gone"]` and the queries return `[]` → 200 with empty arrays.
  - `recent`: assert the `contacts` query received `.in("phone_number_id", allowed)`.

- [ ] **Step 2: Run** `npx vitest run app/api`. Expected: new cases FAIL.

- [ ] **Step 3: Implement** the table above. A thrown `getAllowedLineIds` error becomes a 500, never a pass.

- [ ] **Step 4: Run** `npx vitest run app/api`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(lines): API routes enforce the member's lines`.

---

### Task 6: Members admin screen and restrict-at-invite

**Files:**
- Create: `app/dashboard/settings/members/page.tsx`, `actions.ts`, `loading.tsx`
- Create: `components/settings/members-table.tsx`
- Create: `app/dashboard/settings/members/actions.test.ts`
- Modify: `components/sidebar-nav.tsx` (`ADMIN_NAV_ITEMS`: `{ label: "Members", href: "/dashboard/settings/members", icon: Users }` is taken by Contacts; use `ShieldCheck`)
- Modify: `app/dashboard/actions.ts` (`inviteUser`), `app/dashboard/invite/page.tsx`, `app/dashboard/invite/invite-form.tsx`

**Interfaces:**
- Consumes: `validateRestriction` from Task 2; `isAdmin` from `lib/auth.ts`; `createAdminClient`.
- Produces:

```ts
export type Member = {
  id: string
  email: string | null
  fullName: string | null
  role: string | null          // null until the invite is accepted and a profile exists
  pending: boolean             // invited, not yet signed in
  lineIds: string[] | null     // null = All lines
}
export async function getMembers(): Promise<Member[]>
export async function setMemberLines(userId: string, lineIds: string[] | null): Promise<{ error?: string }>
```

- [ ] **Step 1: Write failing tests** for `setMemberLines` and `inviteUser` (mock `@/lib/auth`, `@/lib/admin`, `@/lib/server`, `next/cache`):
  - non-admin caller → `{ error }`, no write;
  - `lineIds: null` → deletes the row for `userId`;
  - valid lines for an agent → upserts `{ user_id, phone_number_ids, updated_by, updated_at }` on conflict `user_id`;
  - target is an admin with lines → `{ error }`, no write;
  - empty array → `{ error }`, no write;
  - `inviteUser` with role `agent` and lines → after `inviteUserByEmail` resolves with `data.user.id`, the restriction row is inserted for that id;
  - `inviteUser` where the row insert fails → `admin.auth.admin.deleteUser(id)` is called and the result is `{ error }` (Review Focus 2);
  - `inviteUser` with role `admin` and lines → `{ error }`, no invite sent;
  - `inviteUser` with no lines → behaves as today.

- [ ] **Step 2: Run** `npx vitest run app/dashboard`. Expected: FAIL.

- [ ] **Step 3: Implement the actions.**
  - `getMembers`: admin-only (return `[]` otherwise). Uses the admin client: `auth.admin.listUsers()`, `profiles` (`id, full_name, role`), `line_restrictions`. `pending` = no `last_sign_in_at`. Sort admins first, then by name/email.
  - `setMemberLines`: `isAdmin()` gate, load target role and known line ids, `validateRestriction`, then delete or upsert with the admin client, `revalidatePath("/dashboard/settings/members")`.
  - `inviteUser`: read `lines` from the form (`formData.getAll("lines")`; the field `lineMode` is `"all"` or `"only"`). Validate with `validateRestriction` **before** sending the invite. After a successful invite with `lineMode === "only"`, insert the row; on failure delete the user and return `{ error: "Invite cancelled: could not save line access. Try again." }`.

- [ ] **Step 4: Build the UI** following `app/dashboard/settings/phone-numbers/page.tsx` and `components/settings/phone-numbers-table.tsx` for structure, spacing and components.
  - Page: admin gate with `redirect("/dashboard")`, header "Members", subtitle "Choose which phone lines each member can use and see".
  - Table columns: Name / email, Role, Lines, action. Lines cell shows "All lines" or the line labels with their colour dots. Pending users show a "Pending invite" badge. Admin rows have no Edit button.
  - Edit dialog: radio "All lines" / "Only these lines", then a checkbox per line (label + colour). Save is disabled when "Only these lines" has nothing ticked. Errors from the action render inline.
  - Invite form: below Role, the same radio + checkboxes, hidden when Role is Admin. `InvitePage` passes the line list as a prop.

- [ ] **Step 5: Run** `npx vitest run app/dashboard`, `npm run typecheck`, `npm run lint`. Expected: all pass.

- [ ] **Step 6: Check the screens in the browser** with `npm run dev` as an admin: the Members page lists the three current members as "All lines"; the edit dialog opens and validates; the invite form shows and hides the line choice with the role. Do **not** save a restriction here: the table does not exist until Task 7.

- [ ] **Step 7: Commit** `feat(lines): admins choose each member's lines, including at invite`.

---

### Task 7: Rollout and verification (human-run, with the agent assisting)

**Files:**
- Modify: `docs/line-restrictions.sql` only if verification finds a defect.

This task changes the live project. Each step is run by the user or with their explicit go-ahead at that step.

- [ ] **Step 1: Turn off public sign-up** (spec D1): Supabase dashboard → Authentication → Sign In / Providers → "Allow new users to sign up" off. Then check Authentication → Users for unknown accounts and confirm who the admins are.
- [ ] **Step 2: Run `docs/line-restrictions.sql`** in the SQL editor. Expected: success, and `select count(*) from public.line_restrictions` returns 0.
- [ ] **Step 3: Confirm nothing changed for existing members.** As a current member on web: dashboard counts, calls, conversations, voicemail playback and the caller-ID list are the same as before.
- [ ] **Step 4: Deploy the web app** (branch merged per the team's normal flow).
- [ ] **Step 5: Invite a throwaway account restricted to The Launch Pad** from the new invite form. Expected: the invite still works with sign-up off, and the Members page shows it as "Pending invite · The Launch Pad".
- [ ] **Step 6: Run the verification block** at the bottom of `docs/line-restrictions.sql` with that user's id. Expected: zero rows on other lines, `phone_numbers` = 1, the insert fails with an RLS error.
- [ ] **Step 7: Manual checklist as the throwaway account**, on web, the extension panel and the mobile app:
  - a call to the TLP line rings; a call to another line does not, and reaches voicemail or the AI receptionist as it does today when nobody is online;
  - an AI-receptionist transfer on another brand does not reach them;
  - the caller-ID / line pickers (web new-call dialog, panel dialer, mobile dialer and compose) show only TLP;
  - calls, voicemails (including playback), conversations, contacts, the notification bell and dashboard stats show only TLP;
  - a text to another line produces no push on the mobile app;
  - mobile screens behave with one line and with empty lists (messages line filter, recent calls, voicemail tab, contact screen).
  Any defect found in `hourglass-app` is fixed there and noted in the spec.
- [ ] **Step 8: Outbound spike (spec U1).** With the user's go-ahead, add one temporary log line in `handleCallInitiated`'s outgoing branch printing the payload's keys and any SIP/credential identifier, place one outbound call, record what Telnyx sends in the spec under U1, and remove the log line.
- [ ] **Step 9: Delete the throwaway account, then invite the real staff member** with The Launch Pad selected.
