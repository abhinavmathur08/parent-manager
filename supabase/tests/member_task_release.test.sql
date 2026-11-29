-- A-06, FR3-PRIV-2 and spec 3.1 edge cases: a member who leaves, is removed or deletes their
-- account has their open tasks unassigned and drops out of rotations; done work keeps them as
-- "former member"; the parents get one inbox entry with a count and nothing else. Deleting an
-- account also sends the "member_left" entry that leaving and removal send.
begin;
create extension if not exists pgtap with schema extensions;

select plan(27);

create schema tests;
grant usage on schema tests to anon, authenticated;

-- `fresh` puts a sign-in a minute ago in the token, as account deletion needs.
create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', uid, 'role', 'authenticated',
    'amr', json_build_array(json_build_object(
      'method', 'otp', 'timestamp', extract(epoch from now())::bigint - 60))
  )::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function tests.released_entries(uid uuid) returns setof jsonb language sql as $$
  select payload from public.notifications
  where user_id = uid and type = 'household_changes'
    and payload ->> 'event' = 'member_tasks_unassigned'
$$;

-- A (Premium): parents P1 and P2, caregivers C and D, family member F.
-- B: parents B1 and B2, untouched.
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'p1@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'p2@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'c@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'd@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'f@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b1@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b2@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000003', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000004', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000005', 'family'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000002', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');

-- 1 open for C; 2 done by C; 3 rotation P1, C; 4 rotation P1, P2, C starting with C;
-- 5 a chore for P2 with an open occurrence reassigned to C and a done one C did; 6 open for P2;
-- 7 open for F.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id, due_date, repeat, rotation_user_ids) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'One',
   'aaaaaaaa-0000-0000-0000-000000000003', null, null, null),
  ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'Two',
   'aaaaaaaa-0000-0000-0000-000000000003', null, null, null),
  ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'Three', null,
   '2026-12-01', '{"freq": "daily"}',
   array['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000003']::uuid[]),
  ('aaaaaaaa-7777-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', 'Four',
   'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-01', '{"freq": "daily"}',
   array['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002',
         'aaaaaaaa-0000-0000-0000-000000000003']::uuid[]),
  ('aaaaaaaa-7777-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', 'Five',
   'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', '{"freq": "daily"}', null),
  ('aaaaaaaa-7777-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', 'Six',
   'aaaaaaaa-0000-0000-0000-000000000002', null, null, null),
  ('aaaaaaaa-7777-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000a', 'Seven',
   'aaaaaaaa-0000-0000-0000-000000000005', null, null, null);
update public.tasks set done = true where id = 'aaaaaaaa-7777-0000-0000-000000000002';
insert into public.task_occurrences (id, household_id, task_id, original_date, assignee_user_id, done) values
  ('aaaaaaaa-9999-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-7777-0000-0000-000000000005', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', false),
  ('aaaaaaaa-9999-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-7777-0000-0000-000000000005', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', true);

select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('bbbbbbbb-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'B one',
   'bbbbbbbb-0000-0000-0000-000000000002');

reset role;
create temp table versions_before as select id, version, updated_by from public.tasks;

-- ---------------------------------------------------------------------------
-- Caregiver C leaves
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000003');
select public.leave_household('00000000-0000-0000-0000-00000000000a');
reset role;

select is((select assignee_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000001'),
  null, 'their open task is unassigned');
select is((select assignee_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000002'),
  'aaaaaaaa-0000-0000-0000-000000000003'::uuid, 'a done task keeps them as former member');
select is(
  (select array[rotation_user_ids::text, assignee_user_id::text] from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000003'),
  array[null, 'aaaaaaaa-0000-0000-0000-000000000001'],
  'a rotation left with one member becomes their chore');
select is(
  (select array[rotation_user_ids::text, assignee_user_id::text] from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000004'),
  array['{aaaaaaaa-0000-0000-0000-000000000001,aaaaaaaa-0000-0000-0000-000000000002}', null],
  'a longer rotation carries on without them, from the next turn');
select is((select assignee_user_id from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  null, 'an open occurrence reassigned to them goes back to the chore');
select is((select assignee_user_id from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000002'),
  'aaaaaaaa-0000-0000-0000-000000000003'::uuid, 'a done occurrence keeps them');
select is((select assignee_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000006'),
  'aaaaaaaa-0000-0000-0000-000000000002'::uuid, 'other members'' tasks are untouched');
select ok(
  (select bool_and(t.version > b.version and t.updated_by is not distinct from b.updated_by)
   from public.tasks t join versions_before b using (id)
   where t.id in ('aaaaaaaa-7777-0000-0000-000000000001', 'aaaaaaaa-7777-0000-0000-000000000003',
                  'aaaaaaaa-7777-0000-0000-000000000004')),
  'changed tasks sync to devices and nobody is stamped as their editor');

select is(
  array(select tests.released_entries('aaaaaaaa-0000-0000-0000-000000000001')),
  array['{"count": 4, "event": "member_tasks_unassigned"}'::jsonb],
  'parent P1 gets one entry with the count of tasks released, and no names or titles');
select is(
  (select count(*)::int from tests.released_entries('aaaaaaaa-0000-0000-0000-000000000002')),
  1, 'so does parent P2');
select is(
  (select count(*)::int from public.notifications n
   where n.payload ->> 'event' = 'member_tasks_unassigned'
     and n.user_id not in ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002')),
  0, 'helpers, the member who left and other households get no entry');
select is(
  (select assignee_user_id from public.tasks where id = 'bbbbbbbb-7777-0000-0000-000000000001'),
  'bbbbbbbb-0000-0000-0000-000000000002'::uuid, 'another household''s tasks are untouched');

-- ---------------------------------------------------------------------------
-- A parent removes F, then D, who has no tasks
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select public.remove_member('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000005');
select is(
  (select assignee_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000007'),
  null, 'a removed member''s open task is unassigned');
reset role;
select is(
  (select count(*)::int from tests.released_entries('aaaaaaaa-0000-0000-0000-000000000002') as e(p)
   where (p ->> 'count')::int = 1),
  1, 'the parents hear about it');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select public.remove_member('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000004');
reset role;
select is(
  (select count(*)::int from tests.released_entries('aaaaaaaa-0000-0000-0000-000000000002')),
  2, 'removing a member with no open tasks sends nothing');

-- ---------------------------------------------------------------------------
-- P2 deletes their account (FR3-PRIV-2)
-- ---------------------------------------------------------------------------
create temp table left_before as
  select count(*)::int as n from public.notifications
  where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and payload ->> 'event' = 'member_left';
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select is((public.delete_account() ->> 'household_deleted')::boolean, false,
  'the household carries on');
reset role;

select is(
  (select array[rotation_user_ids::text, assignee_user_id::text] from public.tasks
   where id = 'aaaaaaaa-7777-0000-0000-000000000004'),
  array[null, 'aaaaaaaa-0000-0000-0000-000000000001'],
  'they drop out of the rotation');
select is((select assignee_user_id from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000006'),
  null, 'their open task is unassigned');
select is(
  (select count(*)::int from tests.released_entries('aaaaaaaa-0000-0000-0000-000000000001') as e(p)
   where (p ->> 'count')::int = 3),
  1, 'the remaining parent hears how many tasks were released');
select is(
  (select count(*)::int from public.notifications
   where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and payload ->> 'event' = 'member_left')
    - (select n from left_before),
  1, 'and that a member left, as when someone leaves or is removed');
select is(
  (select payload from public.notifications
   where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and payload ->> 'event' = 'member_left'
   order by created_at desc limit 1),
  '{"event": "member_left"}'::jsonb, 'with no name or ID of who left');
select is(
  (select count(*)::int from public.tasks where 'aaaaaaaa-0000-0000-0000-000000000002' = any (rotation_user_ids)),
  0, 'no rotation keeps their ID');
select is(private.erasure_leftovers('aaaaaaaa-0000-0000-0000-000000000002'), '{}'::text[],
  'no registered column keeps their ID');

-- The functions are the server's own.
select ok(not has_function_privilege('authenticated',
  'private.release_member_tasks(uuid, uuid)', 'execute'), 'members can''t release tasks directly');
select ok(not has_function_privilege('authenticated',
  'private.announce_released_tasks(uuid, uuid, integer)', 'execute'), 'or post the entry');

-- A household's last member leaving deletes it; nothing is released or announced.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is((public.leave_household('00000000-0000-0000-0000-00000000000a') ->> 'deleted')::boolean, true,
  'the last parent leaving deletes the household');
reset role;
select is((select count(*)::int from public.tasks where household_id = '00000000-0000-0000-0000-00000000000a'),
  0, 'with its tasks');

select * from finish();
rollback;
