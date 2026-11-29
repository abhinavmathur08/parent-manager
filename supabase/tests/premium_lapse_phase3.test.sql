-- M-05, FR3-CHORE-6, FR3-CHORE-7, FR3-CHK-7, FR3-PAY-2, R3-ACC-3: what a lapse to Free does to
-- Phase 3 data, and what Premium coming back restores. The 3 earliest-created chores keep running
-- with rotation stopped, the rest pause, templates are hidden, helpers lose their tasks, and
-- nothing is deleted. Clients can't change the server's marks. The per-table gates are in
-- tasks_rls, tasks_helpers and task_templates; this test holds the whole lapse together.
begin;
create extension if not exists pgtap with schema extensions;

select plan(29);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function tests.as_server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- Titles of household A's live chores with a mark, read as the server.
create function tests.chores(mark text) returns text[] language plpgsql as $$
declare
  result text[];
begin
  execute format(
    'select coalesce(array_agg(title order by title), ''{}'') from public.tasks
     where household_id = %L and deleted_at is null and (%s)',
    '00000000-0000-0000-0000-00000000000a', mark) into result;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Fixtures: household A on Premium with two parents and a caregiver; household B on Premium.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'p1@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'p2@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'c@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000003', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');
update public.household_entitlements set tier = 'premium';

-- Five chores, created in order; the second rotates P1 and the caregiver. A shared one-off task,
-- a done occurrence and a saved template.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, due_date, repeat, rotation_user_ids) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'c1 Bins', '2026-12-01', '{"freq": "monthly"}',
   array['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002']::uuid[]);
insert into public.tasks (id, household_id, title, due_date, repeat, rotation_user_ids) values
  ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'c2 Bath', '2026-12-01', '{"freq": "daily"}',
   array['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000003']::uuid[]);
insert into public.tasks (id, household_id, title, due_date, after_done_days) values
  ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'c3 Kettle', '2026-12-01', 30);
insert into public.tasks (id, household_id, title, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', 'c4 Sheets', '2026-12-01', '{"freq": "monthly"}');
insert into public.tasks (id, household_id, title, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', 'c5 Plants', '2026-12-01', '{"freq": "monthly"}');
insert into public.tasks (id, household_id, title, shared) values
  ('aaaaaaaa-7777-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', 'x Shared', true);
insert into public.task_occurrences (id, household_id, task_id, original_date, assignee_user_id, done) values
  (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-7777-0000-0000-000000000002',
   '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', true),
  (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-7777-0000-0000-000000000001',
   '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', true);
insert into public.task_templates (id, household_id, name) values
  ('aaaaaaaa-4444-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Weekend away');

select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, due_date, repeat) values
  ('bbbbbbbb-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'B chore', '2026-12-01', '{"freq": "daily"}');

-- ---------------------------------------------------------------------------
-- The lapse (FR3-CHORE-6)
-- ---------------------------------------------------------------------------
select tests.as_server();
update public.household_entitlements set tier = 'free', status = 'expired'
where household_id = '00000000-0000-0000-0000-00000000000a';

select is(tests.chores('lapsed_at is not null'), array['c1 Bins', 'c2 Bath', 'c3 Kettle', 'c4 Sheets', 'c5 Plants'],
  'a lapse marks every live chore, stopping rotations');
select is(tests.chores('paused'), array['c4 Sheets', 'c5 Plants'],
  'chores past the 3 earliest-created pause');
select is(tests.chores('lapsed_at is null and repeat is null and after_done_days is null'), array['x Shared'],
  'one-off tasks aren''t marked');
select is(
  (select rotation_user_ids from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000002'),
  array['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000003']::uuid[],
  'the stopped rotation is kept');
-- Each stopped rotation keeps the turn it had: P1 did c1's last, so it's P2's. c2's turn was the
-- caregiver's, who loses access on Free, so it goes to the first parent (decided 2026-11-29).
select is((select lapse_turn_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000002'::uuid, 'a stopped rotation keeps the turn it had');
select is((select lapse_turn_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000002'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'a helper''s turn goes to the first parent in the rotation');
select is(tests.chores('lapse_turn_user_id is null and (repeat is not null or after_done_days is not null)'),
  array['c3 Kettle', 'c4 Sheets', 'c5 Plants'], 'chores without a rotation have no stopped turn');
select is(tests.chores('paused_at is not null'), array['c4 Sheets', 'c5 Plants'],
  'paused chores record when they paused');
select is((select lapsed_at from public.tasks where id = 'bbbbbbbb-7777-0000-0000-000000000001'), null,
  'another household''s chores are untouched');

-- Nothing is deleted.
select is((select count(*)::int from public.tasks
  where household_id = '00000000-0000-0000-0000-00000000000a' and deleted_at is null), 6,
  'no task is deleted');
select is((select count(*)::int from public.task_occurrences
  where household_id = '00000000-0000-0000-0000-00000000000a' and deleted_at is null), 2,
  'no occurrence is deleted');
select is((select count(*)::int from public.task_templates
  where household_id = '00000000-0000-0000-0000-00000000000a'), 1, 'the saved template is kept');

-- Templates are hidden, and kept in export (FR3-CHK-7).
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is_empty($$select id from public.task_templates$$, 'templates are hidden from parents on Free');
select is(
  jsonb_array_length(public.export_household_data('00000000-0000-0000-0000-00000000000a') -> 'tables' -> 'task_templates'),
  1, 'the template stays in the household export');
select is((select count(*)::int from public.tasks where paused), 2, 'parents still see the paused chores');

-- Helpers lose their tasks (R3-ACC-3).
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000003');
select is_empty($$select id from public.tasks$$, 'the caregiver sees no tasks after a lapse');

-- Clients can't change the marks.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
update public.tasks set paused = false, lapsed_at = null, paused_at = null, resume_on = '2020-01-01',
  lapse_turn_user_id = 'aaaaaaaa-0000-0000-0000-000000000001'
where id = 'aaaaaaaa-7777-0000-0000-000000000004';
select ok(
  (select paused and lapsed_at is not null and paused_at is not null and resume_on is null
     and lapse_turn_user_id is null from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000004'),
  'a parent can''t unpause a chore, set its resume date or its stopped turn');
insert into public.tasks (id, household_id, title, paused, lapsed_at, resume_on) values
  ('aaaaaaaa-7777-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000a', 'Sneaky', true, now(), '2020-01-01');
select ok(
  (select not paused and lapsed_at is null and resume_on is null from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000007'),
  'a new task never arrives marked');

-- The cap counts running chores: 3 run, so a 4th is refused (FR3-CHORE-7).
select throws_ok(
  $$update public.tasks set due_date = '2026-12-02', repeat = '{"freq": "daily"}'
    where id = 'aaaaaaaa-7777-0000-0000-000000000006'$$,
  '23514', null, 'a 4th running chore is refused on Free');

-- A paused chore that stops repeating is an ordinary task again.
update public.tasks set repeat = null where id = 'aaaaaaaa-7777-0000-0000-000000000005';
select ok(
  (select not paused and lapsed_at is null from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000005'),
  'a paused chore that stops repeating is no longer paused');

-- Deleting a running chore lets the earliest paused one resume, from today.
update public.tasks set deleted_at = now() where id = 'aaaaaaaa-7777-0000-0000-000000000001';
select ok(
  (select not paused and resume_on = private.household_today(household_id) and lapsed_at is not null
   from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000004'),
  'deleting a running chore resumes the earliest paused one from today, without rotation');
select is(tests.chores('not paused and (repeat is not null or after_done_days is not null)'),
  array['c2 Bath', 'c3 Kettle', 'c4 Sheets'], 'so 3 chores run again');

-- ---------------------------------------------------------------------------
-- Premium again
-- ---------------------------------------------------------------------------
-- On Premium, c5 repeats again; a second lapse pauses it, as the 4th earliest.
select tests.as_server();
update public.household_entitlements set tier = 'premium', status = 'active'
where household_id = '00000000-0000-0000-0000-00000000000a';
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
update public.tasks set repeat = '{"freq": "monthly"}' where id = 'aaaaaaaa-7777-0000-0000-000000000005';
select tests.as_server();
update public.household_entitlements set tier = 'free', status = 'expired'
where household_id = '00000000-0000-0000-0000-00000000000a';
select is(tests.chores('paused'), array['c5 Plants'], 'a second lapse pauses the chore past the cap');
select is(
  (select updated_by from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000005'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'the server''s marks keep who last changed the task');

update public.household_entitlements set tier = 'premium', status = 'active'
where household_id = '00000000-0000-0000-0000-00000000000a';
select is(tests.chores('paused or lapsed_at is not null'), '{}'::text[],
  'with Premium back no chore is paused or stopped');
select is(
  (select resume_on from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000005'),
  private.household_today('00000000-0000-0000-0000-00000000000a'),
  'the paused chore resumes from today');
select is(
  (select resume_on from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000003'), null,
  'a chore that kept running has no resume date');
select ok(
  (select paused_at is not null and lapse_turn_user_id is null from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000005'),
  'a resumed chore keeps when it paused, so its held occurrence can stay (decided 2026-11-29)');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000003');
select is((select array_agg(title order by title) from public.tasks), array['c2 Bath', 'x Shared'],
  'the caregiver sees their rotation and shared tasks again');

select * from finish();
rollback;
