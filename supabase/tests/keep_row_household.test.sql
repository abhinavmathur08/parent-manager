-- SR3-H1 (#410), NFR3-SEC-1, R3-ACC-1, D-25, D-16: row triggers and RLS see the household a row
-- is stored in, never one the client sends.
--
-- 1. Every public table with a household_id column refuses a change to it first on update
--    (aa_keep_household), so a table added later without it fails here.
-- 2. A caregiver of household A who is also a parent of household X can't pass A's parent-only
--    rules by sending X's ID (the cases phase3_security_review.test.sql marks TODO).
-- 3. A parent of both A and X can't move A's rows into X, on synced and unsynced tables.
-- 4. A new synced table gets the rule from enable_sync.
--
-- Dual membership is the state SR3-M1 (#411) leaves. #411 refuses it with a unique index, which
-- this test drops inside its transaction: the rule must hold even if that state existed.
begin;
create extension if not exists pgtap with schema extensions;

select plan(17);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The rule is on every household table and fires first
-- ---------------------------------------------------------------------------
select is_empty(
  $$select c.relname::text
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'household_id' and not a.attisdropped
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and not exists (
        select 1 from pg_trigger t
        where t.tgrelid = c.oid and t.tgname = 'aa_keep_household' and not t.tgisinternal)$$,
  'every public table with household_id has aa_keep_household');

select is_empty(
  $$select c.relname::text || '.' || t.tgname
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and not t.tgisinternal
      and t.tgtype & 2 = 2 and t.tgtype & 16 = 16 and t.tgtype & 1 = 1
      and exists (select 1 from pg_trigger p where p.tgrelid = c.oid and p.tgname = 'aa_keep_household')
      and t.tgname::text collate "C" < 'aa_keep_household' collate "C"$$,
  'no row-level before-update trigger fires before aa_keep_household');

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
drop index if exists public.household_members_one_active;

-- Household A (Premium): parent P, caregiver C. Household X: C and P are also its parents.
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a-parent@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'a-caregiver@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000c', 'Household X', 'US', 'en-US', 'us_customary', 'America/New_York', 7);

insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000004', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-000000000004', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000c');

-- P's rows in A: a shared task of P's, a private task for C, a shared chore with one open
-- occurrence of P's, a shared event, a person and a template.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, shared, assignee_user_id, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Shared', true,
   'aaaaaaaa-0000-0000-0000-000000000001', null, null),
  ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'For C', false,
   'aaaaaaaa-0000-0000-0000-000000000004', null, null),
  ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'Bins', true,
   'aaaaaaaa-0000-0000-0000-000000000001', '2026-12-01', '{"freq": "daily"}');
insert into public.task_occurrences (id, household_id, task_id, original_date, assignee_user_id) values
  ('aaaaaaaa-9999-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-7777-0000-0000-000000000003', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001');
insert into public.events (id, household_id, title, starts_at, ends_at, shared) values
  ('aaaaaaaa-8888-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Swimming',
   '2026-12-01 09:00+00', '2026-12-01 10:00+00', true);
insert into public.household_people (id, household_id, display_name, kind, age_band) values
  ('aaaaaaaa-1111-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Bean', 'child', 'toddler');
insert into public.task_templates (id, household_id, name) values
  ('aaaaaaaa-4444-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Weekend away');

-- ---------------------------------------------------------------------------
-- 2. A caregiver's role is checked in A, whatever household they send
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000004');

select throws_ok(
  $$update public.tasks set title = 'Edited' where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'control: a caregiver cannot edit a parent''s task');
select throws_ok(
  $$update public.tasks set title = 'Edited', household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot edit a parent''s task by sending their other household''s ID');
select throws_ok(
  $$update public.tasks set shared = true, household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000002'$$,
  '42501', null, 'a caregiver cannot share a private task by sending their other household''s ID');
select throws_ok(
  $$update public.tasks set deleted_at = now(), household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot delete a parent''s task by sending their other household''s ID');
select throws_ok(
  $$update public.tasks set repeat = '{"freq": "weekly"}', household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000003'$$,
  '42501', null, 'a caregiver cannot change a chore''s repeat by sending their other household''s ID');
select throws_ok(
  $$update public.task_occurrences set skipped = true, household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-9999-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot skip a parent''s occurrence by sending their other household''s ID');
select throws_ok(
  $$update public.task_occurrences set assignee_user_id = 'aaaaaaaa-0000-0000-0000-000000000004',
      household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-9999-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot reassign a parent''s occurrence by sending their other household''s ID');
select throws_ok(
  $$update public.events set title = 'Edited', household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-8888-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot edit a parent''s shared event by sending their other household''s ID');

-- The caregiver can still tick off their own task.
select lives_ok(
  $$update public.tasks set done = true where id = 'aaaaaaaa-7777-0000-0000-000000000002'$$,
  'a caregiver can still mark their own task done');

reset role;
select ok(
  (select title = 'Shared' and deleted_at is null and household_id = '00000000-0000-0000-0000-00000000000a'
   from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000001')
  and (select not shared and done and household_id = '00000000-0000-0000-0000-00000000000a'
       from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000002')
  and (select repeat = '{"freq": "daily"}'::jsonb from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000003')
  and (select not skipped and assignee_user_id = 'aaaaaaaa-0000-0000-0000-000000000001'
       from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001')
  and (select title = 'Swimming' from public.events where id = 'aaaaaaaa-8888-0000-0000-000000000001'),
  'A''s tasks, occurrence and event are unchanged by the caregiver, and all stay in A');

-- ---------------------------------------------------------------------------
-- 3. A parent of both households can't move A's rows into X
-- ---------------------------------------------------------------------------
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');

select throws_ok(
  $$update public.tasks set household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'a parent of both cannot move a synced row (task) to the other household');
select throws_ok(
  $$update public.household_people set household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-1111-0000-0000-000000000001'$$,
  '42501', null, 'a parent of both cannot move an unsynced row (person) to the other household');
select throws_ok(
  $$update public.task_templates set household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-4444-0000-0000-000000000001'$$,
  '42501', null, 'a parent of both cannot move an unsynced row (template) to the other household');
select lives_ok(
  $$update public.tasks set title = 'Renamed', household_id = '00000000-0000-0000-0000-00000000000a'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  'sending the row''s own household is fine');

-- ---------------------------------------------------------------------------
-- 4. New synced tables get the rule from enable_sync
-- ---------------------------------------------------------------------------
reset role;
create table public.keep_test_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
alter table public.keep_test_items enable row level security;
select private.enable_sync('public.keep_test_items');
select ok(exists (
  select 1 from pg_trigger
  where tgrelid = 'public.keep_test_items'::regclass and tgname = 'aa_keep_household'),
  'enable_sync adds aa_keep_household to a new table');

select * from finish();
rollback;
