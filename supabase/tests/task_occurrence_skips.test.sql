-- T-03.2, FR3-CHORE-3, NFR3-SEC-1: the server records who skipped a chore's occurrence and when,
-- whatever the device sends; unskipping clears both; another household can neither read nor
-- skip the occurrences; account deletion clears the member.
begin;
create extension if not exists pgtap with schema extensions;

select plan(12);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a-parent@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'a-partner@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b-parent@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1);

insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Bins',
   '2026-12-01', '{"freq": "weekly", "weekdays": [2]}');

-- A device that claims someone else skipped it is overruled.
insert into public.task_occurrences (id, household_id, task_id, original_date, skipped, skipped_by, skipped_at)
values ('aaaaaaaa-9999-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
        'aaaaaaaa-7777-0000-0000-000000000001', '2026-12-01', true,
        'aaaaaaaa-0000-0000-0000-000000000002', '2020-01-01');
select is(
  (select skipped_by from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'the server records who skipped it');
select ok(
  (select skipped_at > now() - interval '1 minute' from public.task_occurrences
   where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  'and when');

-- The partner reassigns it: the skip stays the first parent's.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
update public.task_occurrences set assignee_user_id = 'aaaaaaaa-0000-0000-0000-000000000002',
  skipped_by = 'aaaaaaaa-0000-0000-0000-000000000002'
  where id = 'aaaaaaaa-9999-0000-0000-000000000001';
select is(
  (select skipped_by from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'another change keeps who skipped it');

update public.task_occurrences set skipped = false where id = 'aaaaaaaa-9999-0000-0000-000000000001';
select is(
  (select array[skipped_by::text, skipped_at::text] from public.task_occurrences
   where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  array[null, null]::text[], 'unskipping clears who and when');

update public.task_occurrences set skipped = true where id = 'aaaaaaaa-9999-0000-0000-000000000001';
select is(
  (select skipped_by from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000002'::uuid, 'skipping again records the new member');

-- A done occurrence has no skip stamp.
insert into public.task_occurrences (id, household_id, task_id, original_date, done, skipped_by)
values ('aaaaaaaa-9999-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a',
        'aaaaaaaa-7777-0000-0000-000000000001', '2026-12-08', true,
        'aaaaaaaa-0000-0000-0000-000000000002');
select is(
  (select skipped_by from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000002'),
  null, 'a device can''t stamp a skip that didn''t happen');

-- Isolation (NFR3-SEC-1).
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
select is_empty(
  $$select skipped_by from public.task_occurrences where household_id = '00000000-0000-0000-0000-00000000000a'$$,
  'household B reads none of household A''s skips');
select is_empty(
  $$update public.task_occurrences set skipped = false
    where household_id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'household B can''t unskip household A''s occurrences');
select throws_ok(
  $$insert into public.task_occurrences (id, household_id, task_id, original_date, skipped) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-7777-0000-0000-000000000001',
     '2026-12-15', true)$$,
  '42501', null, 'household B can''t skip household A''s chore');

-- Deletion (FR3-PRIV-2): the skipper becomes "former member".
reset role;
select is(
  (select count(*)::int from private.deletion_registry
   where table_name = 'public.task_occurrences'::regclass and column_name = 'skipped_by'
     and scope = 'user'),
  1, 'skipped_by is registered for account deletion');
select private.erase_user('aaaaaaaa-0000-0000-0000-000000000002');
select is(
  (select skipped_by from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  null, 'account deletion clears who skipped it');
select isnt(
  (select skipped_at from public.task_occurrences where id = 'aaaaaaaa-9999-0000-0000-000000000001'),
  null, 'and keeps when');

select * from finish();
rollback;
