-- Undo for docs/line-restrictions.sql
--
-- Run in: Supabase dashboard -> SQL Editor. Safe to re-run.
--
-- To lift the restriction for ONE member, do not run this. Delete their row:
--   delete from public.line_restrictions where user_id = '<USER_UUID>';
--
-- IMPORTANT: roll the web app back to a build from before the line-restriction
-- change BEFORE running this. That build's server code reads
-- line_restrictions on every inbound call.

-- 3. Restrictive policies
drop policy if exists "Line restriction" on public.phone_numbers;
drop policy if exists "Line restriction" on public.calls;
drop policy if exists "Line restriction" on public.conversations;
drop policy if exists "Line restriction" on public.messages;
drop policy if exists "Line restriction" on public.contacts;
drop policy if exists "Line restriction" on public.voicemails;
drop policy if exists "Line restriction" on public.call_transcript_segments;
drop policy if exists "Line restriction" on public.notifications;

-- 4. Voicemail audio bucket: restore the original policy exactly
drop policy if exists "Authenticated can read voicemail objects" on storage.objects;
create policy "Authenticated can read voicemail objects"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'voicemails');

-- 2. Functions
drop function if exists public.line_allowed(uuid);
drop function if exists public.is_line_restricted();

-- 1. Table (its own policy goes with it)
drop table if exists public.line_restrictions;
