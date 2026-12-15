-- Line-restricted members
--
-- Lets an admin limit a member to specific phone lines. A member with NO row in
-- line_restrictions is unrestricted and sees everything, exactly as before.
--
-- Run in: Supabase dashboard -> SQL Editor (this repo keeps no migrations).
-- Safe to re-run. Undo with docs/line-restrictions-undo.sql.
-- Design: docs/superpowers/specs/2026-12-15-line-restricted-members-design.md
--
-- IMPORTANT: run this BEFORE deploying the web app change. The server reads
-- line_restrictions on every inbound call.

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------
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
  on public.line_restrictions for select
  to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

-- No insert/update/delete policy on purpose: writes go through the server's
-- admin client after an admin check, so a member can never lift their own
-- restriction.

-- ---------------------------------------------------------------------------
-- 2. Functions
-- ---------------------------------------------------------------------------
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
           select 1 from public.line_restrictions r
            where r.user_id = (select auth.uid()))
      or exists (
           select 1 from public.line_restrictions r
            where r.user_id = (select auth.uid())
              and line = any (r.phone_number_ids));
$$;

revoke all on function public.is_line_restricted() from public, anon;
revoke all on function public.line_allowed(uuid) from public, anon;
grant execute on function public.is_line_restricted() to authenticated;
grant execute on function public.line_allowed(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Restrictive policies
--
-- Existing policies are left alone. A RESTRICTIVE policy is AND-ed with them,
-- so for an unrestricted member (the functions return "allowed") nothing
-- changes. FOR ALL covers reads and writes: a restricted member cannot insert
-- or update a row on another line either.
--
-- Every policy starts with "not (select is_line_restricted())". Wrapped in a
-- SELECT it is evaluated once per statement, so an unrestricted member pays
-- one cheap lookup per query instead of a function call per row.
-- ---------------------------------------------------------------------------
drop policy if exists "Line restriction" on public.phone_numbers;
create policy "Line restriction" on public.phone_numbers
  as restrictive for all to authenticated
  using (not (select public.is_line_restricted()) or public.line_allowed(id))
  with check (not (select public.is_line_restricted()) or public.line_allowed(id));

drop policy if exists "Line restriction" on public.calls;
create policy "Line restriction" on public.calls
  as restrictive for all to authenticated
  using (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id))
  with check (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id));

drop policy if exists "Line restriction" on public.conversations;
create policy "Line restriction" on public.conversations
  as restrictive for all to authenticated
  using (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id))
  with check (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id));

drop policy if exists "Line restriction" on public.messages;
-- A message carries its own line AND a conversation. Checking only the line
-- would let a restricted member pair a line they may use with another line's
-- conversation id and write into that brand's thread, so a new or changed
-- message must also sit in a conversation on the same line.
create policy "Line restriction" on public.messages
  as restrictive for all to authenticated
  using (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id))
  with check (
    not (select public.is_line_restricted())
    or (public.line_allowed(phone_number_id)
        and exists (
          select 1 from public.conversations v
           where v.id = conversation_id
             and v.phone_number_id = messages.phone_number_id))
  );

drop policy if exists "Line restriction" on public.contacts;
create policy "Line restriction" on public.contacts
  as restrictive for all to authenticated
  using (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id))
  with check (not (select public.is_line_restricted()) or public.line_allowed(phone_number_id));

-- Children of a call follow the call. The subquery runs with the caller's
-- rights, so it inherits the calls rule above.
drop policy if exists "Line restriction" on public.voicemails;
create policy "Line restriction" on public.voicemails
  as restrictive for all to authenticated
  using (
    not (select public.is_line_restricted())
    or exists (select 1 from public.calls c where c.id = call_id)
  )
  with check (
    not (select public.is_line_restricted())
    or exists (select 1 from public.calls c where c.id = call_id)
  );

drop policy if exists "Line restriction" on public.call_transcript_segments;
create policy "Line restriction" on public.call_transcript_segments
  as restrictive for all to authenticated
  using (
    not (select public.is_line_restricted())
    or exists (select 1 from public.calls c where c.id = call_id)
  )
  with check (
    not (select public.is_line_restricted())
    or exists (select 1 from public.calls c where c.id = call_id)
  );

-- Notifications carry no line, only a link: a call id for missed_call and
-- voicemail, a conversation id for unread_message. Unknown types are hidden
-- from restricted members. Compared as text so the reference_id column type
-- does not matter.
drop policy if exists "Line restriction" on public.notifications;
create policy "Line restriction" on public.notifications
  as restrictive for all to authenticated
  using (
    not (select public.is_line_restricted())
    or (type in ('missed_call', 'voicemail')
        and exists (select 1 from public.calls c where c.id::text = reference_id::text))
    or (type = 'unread_message'
        and exists (select 1 from public.conversations v where v.id::text = reference_id::text))
  )
  with check (
    not (select public.is_line_restricted())
    or (type in ('missed_call', 'voicemail')
        and exists (select 1 from public.calls c where c.id::text = reference_id::text))
    or (type = 'unread_message'
        and exists (select 1 from public.conversations v where v.id::text = reference_id::text))
  );

-- ---------------------------------------------------------------------------
-- 4. Voicemail audio bucket becomes server-only
--
-- This policy let any signed-in member list and download every voicemail file
-- directly, bypassing the rules above. No client reads the bucket: audio is
-- served through GET /api/voicemails/[id]/audio, which signs a short-lived URL
-- with the server's admin client.
-- ---------------------------------------------------------------------------
drop policy if exists "Authenticated can read voicemail objects" on storage.objects;

-- ---------------------------------------------------------------------------
-- 5. Verification (run by hand; substitute the ids; always ends in ROLLBACK)
--
-- RESTRICTED_USER_UUID : a member who has a line_restrictions row
-- LINE_UUID            : the one line they are allowed
-- OTHER_LINE_UUID      : any other line
-- ---------------------------------------------------------------------------
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<RESTRICTED_USER_UUID>","role":"authenticated"}';
--
--   select 'calls (allowed line only)' as t, count(*) from public.calls
--   union all select 'calls on other lines (expect 0)', count(*)
--                from public.calls where phone_number_id <> '<LINE_UUID>'
--   union all select 'voicemails', count(*) from public.voicemails
--   union all select 'transcript segments', count(*) from public.call_transcript_segments
--   union all select 'conversations', count(*) from public.conversations
--   union all select 'messages', count(*) from public.messages
--   union all select 'contacts', count(*) from public.contacts
--   union all select 'notifications', count(*) from public.notifications
--   union all select 'phone_numbers (expect 1)', count(*) from public.phone_numbers;
--
--   -- Expect: new row violates row-level security policy
--   insert into public.conversations (phone_number_id, contact_number)
--     values ('<OTHER_LINE_UUID>', '+15550000000');
-- rollback;
--
-- Same again for a message that pairs the allowed line with another line's
-- conversation (OTHER_CONVERSATION_UUID: any conversation on OTHER_LINE_UUID).
-- Expect: new row violates row-level security policy.
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<RESTRICTED_USER_UUID>","role":"authenticated"}';
--   insert into public.messages (conversation_id, phone_number_id, direction, body, status)
--     values ('<OTHER_CONVERSATION_UUID>', '<LINE_UUID>', 'outbound', 'test', 'queued');
-- rollback;
--
-- Cost check for existing members: as an UNRESTRICTED member, run
--   explain analyze select count(*) from public.calls;
-- The plan should show is_line_restricted() once as an InitPlan, not a
-- line_allowed() filter evaluated on every row.
--
-- Then repeat the SELECT with an UNRESTRICTED member's id: every count must
-- equal the table's real total.
