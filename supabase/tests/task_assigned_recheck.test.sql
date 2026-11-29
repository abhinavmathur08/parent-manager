-- SR3-L2 (#413), FR3-NOT-3, R3-ACC-3, NFR3-SEC-2: an "assigned to you" push is checked again when
-- it's sent. It names only the tasks still the member's to do; with none, or for a helper whose
-- household lapsed, nothing is sent. A waiting entry batches only within its own household.
begin;
create extension if not exists pgtap with schema extensions;

select plan(10);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Sends what's waiting, as when quiet hours or the hour's batching end, and keeps what was sent.
create table tests.sent (user_id uuid, payload jsonb, round int);
create function tests.send(n int) returns void language plpgsql as $$
begin
  update public.notifications set deliver_at = now() where pushed_at is null and deliver_at is not null;
  insert into tests.sent select c.user_id, c.payload, n from public.claim_pushes() c
  where c.type = 'task_assigned';
end;
$$;

-- Household A (Premium): parents P1 and P2, caregiver C. Household B: parent Q.
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'p1@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'p2@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'c@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'q@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'B', 'US', 'en-US', 'us_customary', 'America/New_York', 7);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000003', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id = '00000000-0000-0000-0000-00000000000a';
insert into public.notification_prefs (user_id, quiet_start_minute, quiet_end_minute)
select id, 0, 0 from auth.users;

-- ---------------------------------------------------------------------------
-- Unassigned, deleted or done before the push goes
-- ---------------------------------------------------------------------------
-- P1 gives C three tasks in one batch, then takes one back and deletes another.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Kept',
   'aaaaaaaa-0000-0000-0000-000000000003'),
  ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'Taken back',
   'aaaaaaaa-0000-0000-0000-000000000003'),
  ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'Deleted',
   'aaaaaaaa-0000-0000-0000-000000000003');
update public.tasks set assignee_user_id = null where id = 'aaaaaaaa-7777-0000-0000-000000000002';
update public.tasks set deleted_at = now() where id = 'aaaaaaaa-7777-0000-0000-000000000003';
reset role;
select is(
  (select jsonb_array_length(payload -> 'task_ids') from public.notifications
   where user_id = 'aaaaaaaa-0000-0000-0000-000000000003' and type = 'task_assigned'),
  3, 'the waiting entry names all three');
select tests.send(1);
select results_eq(
  $$select payload from tests.sent
    where round = 1 and user_id = 'aaaaaaaa-0000-0000-0000-000000000003'$$,
  $$values ('{"task_ids": ["aaaaaaaa-7777-0000-0000-000000000001"]}'::jsonb)$$,
  'the push names only the task still assigned to the helper');

-- One task, taken back before the push: nothing goes.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('aaaaaaaa-7777-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', 'Unassigned',
   'aaaaaaaa-0000-0000-0000-000000000003');
update public.tasks set assignee_user_id = 'aaaaaaaa-0000-0000-0000-000000000002'
where id = 'aaaaaaaa-7777-0000-0000-000000000004';
reset role;
select tests.send(2);
select is(
  (select count(*)::int from tests.sent
   where round = 2 and user_id = 'aaaaaaaa-0000-0000-0000-000000000003'),
  0, 'a helper unassigned meanwhile gets no push (SR3-L2)');
select is(
  (select payload from tests.sent
   where round = 2 and user_id = 'aaaaaaaa-0000-0000-0000-000000000002'),
  '{"task_ids": ["aaaaaaaa-7777-0000-0000-000000000004"]}'::jsonb,
  'the new assignee gets theirs');

-- An occurrence handed to C, then completed before the push.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', 'Bins',
   '2026-12-01', '{"freq": "daily"}');
insert into public.task_occurrences (id, household_id, task_id, original_date, assignee_user_id) values
  ('aaaaaaaa-8888-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-7777-0000-0000-000000000005', '2026-12-08', 'aaaaaaaa-0000-0000-0000-000000000003');
update public.task_occurrences set done = true, done_at = now()
where id = 'aaaaaaaa-8888-0000-0000-000000000001';
reset role;
select ok(
  exists (select 1 from public.notifications
          where user_id = 'aaaaaaaa-0000-0000-0000-000000000003' and pushed_at is null
            and payload -> 'task_ids' ? 'aaaaaaaa-7777-0000-0000-000000000005'),
  'handing C an occurrence queues an entry');
select tests.send(3);
select is(
  (select count(*)::int from tests.sent
   where round = 3 and user_id = 'aaaaaaaa-0000-0000-0000-000000000003'),
  0, 'an occurrence done before the push sends nothing');

-- ---------------------------------------------------------------------------
-- A lapse
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('aaaaaaaa-7777-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', 'For C',
   'aaaaaaaa-0000-0000-0000-000000000003'),
  ('aaaaaaaa-7777-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000a', 'For P2',
   'aaaaaaaa-0000-0000-0000-000000000002');
reset role;
update public.household_entitlements set tier = 'free'
where household_id = '00000000-0000-0000-0000-00000000000a';
select tests.send(4);
select is(
  (select count(*)::int from tests.sent
   where round = 4 and user_id = 'aaaaaaaa-0000-0000-0000-000000000003'),
  0, 'a helper in a household that lapsed gets no push');
select is(
  (select payload from tests.sent
   where round = 4 and user_id = 'aaaaaaaa-0000-0000-0000-000000000002'),
  '{"task_ids": ["aaaaaaaa-7777-0000-0000-000000000007"]}'::jsonb,
  'a parent in the same household still does');
update public.household_entitlements set tier = 'premium'
where household_id = '00000000-0000-0000-0000-00000000000a';

-- ---------------------------------------------------------------------------
-- Batching per household
-- ---------------------------------------------------------------------------
-- C has an entry waiting in A, leaves A and joins B, where Q assigns a task within the hour.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('aaaaaaaa-7777-0000-0000-000000000008', '00000000-0000-0000-0000-00000000000a', 'Before leaving',
   'aaaaaaaa-0000-0000-0000-000000000003');
reset role;
update public.household_members set status = 'removed'
where household_id = '00000000-0000-0000-0000-00000000000a'
  and user_id = 'aaaaaaaa-0000-0000-0000-000000000003';
update public.household_entitlements set tier = 'premium'
where household_id = '00000000-0000-0000-0000-00000000000b';
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000003', 'caregiver');
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id) values
  ('bbbbbbbb-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'In B',
   'aaaaaaaa-0000-0000-0000-000000000003');
reset role;
select results_eq(
  $$select household_id, payload -> 'task_ids' from public.notifications
    where user_id = 'aaaaaaaa-0000-0000-0000-000000000003' and type = 'task_assigned'
      and pushed_at is null
    order by household_id$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, '["aaaaaaaa-7777-0000-0000-000000000008"]'::jsonb),
           ('00000000-0000-0000-0000-00000000000b'::uuid, '["bbbbbbbb-7777-0000-0000-000000000001"]'::jsonb)$$,
  'an assignment in the new household gets its own entry, not the old one''s');
select tests.send(5);
select results_eq(
  $$select payload from tests.sent
    where round = 5 and user_id = 'aaaaaaaa-0000-0000-0000-000000000003'$$,
  $$values ('{"task_ids": ["bbbbbbbb-7777-0000-0000-000000000001"]}'::jsonb)$$,
  'the new household''s push goes, and the old one''s doesn''t');

select * from finish();
rollback;
