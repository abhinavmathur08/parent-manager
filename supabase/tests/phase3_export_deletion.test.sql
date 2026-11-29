-- A-06, FR3-PRIV-1 and FR3-PRIV-2: a household export holds every Phase 3 table, also after a
-- lapse; household deletion leaves no Phase 3 row; another household's rows stay; account
-- deletion leaves the member's ID in no rotation.
begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Every public table Phase 3 added. A new one belongs here too.
create function tests.phase3_tables() returns text[] language sql as $$
  select array['tasks', 'task_occurrences', 'checklists', 'checklist_dismissals', 'task_templates',
               'task_template_items']
$$;

create function tests.phase3_rows(hid uuid) returns jsonb language plpgsql as $$
declare
  t text;
  n bigint;
  counts jsonb := '{}';
begin
  foreach t in array tests.phase3_tables() loop
    execute format('select count(*) from public.%I where household_id = $1', t) into n using hid;
    counts := counts || jsonb_build_object(t, n);
  end loop;
  return counts;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a1@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'a2@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b1@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b2@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'b3@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'GB', 'en-GB', 'metric', 'Europe/London', 1),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'US', 'en-US', 'us_customary', 'America/New_York', 7);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000003', 'family');
update public.household_entitlements set tier = 'premium';

-- A row in every Phase 3 table, in both households.
create function tests.seed(hid uuid, uid uuid, n int) returns void language plpgsql as $$
declare
  task uuid := format('%s-7777-0000-0000-00000000000%s', left(uid::text, 8), n)::uuid;
  template uuid := format('%s-4444-0000-0000-00000000000%s', left(uid::text, 8), n)::uuid;
begin
  perform tests.as_user(uid);
  insert into public.tasks (id, household_id, title, due_date, repeat) values
    (task, hid, 'Bins', '2026-12-01', '{"freq": "weekly", "weekdays": [2]}');
  insert into public.tasks (id, household_id, template_item_id, source_kind, source_id) values
    (gen_random_uuid(), hid, 'checklist_item.newborn.agree_visitors', 'source.checklist', gen_random_uuid());
  insert into public.task_occurrences (id, household_id, task_id, original_date, done) values
    (gen_random_uuid(), hid, task, '2026-12-01', true);
  insert into public.checklists (id, household_id, template_id, anchor_date) values
    (gen_random_uuid(), hid, 'checklist.newborn.first_weeks', '2026-11-30');
  insert into public.checklist_dismissals (id, household_id, template_id) values
    (gen_random_uuid(), hid, 'checklist.expecting.paperwork');
  insert into public.task_templates (id, household_id, name) values (template, hid, 'Weekend away');
  insert into public.task_template_items (household_id, template_id, position, title, template_item_id) values
    (hid, template, 0, 'Pack the car', null),
    (hid, template, 1, null, 'checklist_item.newborn.agree_visitors');
  perform set_config('role', 'postgres', true);
end;
$$;

select tests.seed('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 1);
select tests.seed('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 2);
reset role;

-- ---------------------------------------------------------------------------
-- Export (FR3-PRIV-1)
-- ---------------------------------------------------------------------------
select ok(
  (select bool_and(exists (select 1 from private.export_registry r
                           where r.table_name = format('public.%I', t)::regclass and r.scope = 'household'))
   from unnest(tests.phase3_tables()) t),
  'every Phase 3 table is registered for the household export');

-- After a lapse, Premium-only data (templates, rotations) is still exported (FR3-PRIV-1, FR-PAY-10).
update public.household_entitlements set tier = 'free'
where household_id = '00000000-0000-0000-0000-00000000000a';

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
create temporary table a_export as
  select public.export_household_data('00000000-0000-0000-0000-00000000000a') as data;
grant select on a_export to authenticated;

select is(
  (select array_agg(t order by t) from unnest(tests.phase3_tables()) t, a_export
   where jsonb_array_length(data -> 'tables' -> t) > 0),
  (select array_agg(t order by t) from unnest(tests.phase3_tables()) t),
  'the household export has rows in every Phase 3 table, also after a lapse');
select is(
  (select array_agg(distinct x ->> 'household_id') from a_export,
     unnest(tests.phase3_tables()) t, jsonb_array_elements(data -> 'tables' -> t) x),
  array['00000000-0000-0000-0000-00000000000a'], 'with the household''s own rows only');
select ok(
  (select (data #> '{tables,task_template_items}') @>
     '[{"template_item_id": "checklist_item.newborn.agree_visitors"}, {"title": "Pack the car"}]'
   from a_export),
  'template items keep their starter item ID or their own text');
select ok(
  (select (data #> '{tables,tasks}') @> '[{"repeat": {"freq": "weekly"}}]' from a_export),
  'chores keep their rule');

-- A task is household data, never in an account export.
select ok(
  (select not (public.export_account_data() -> 'tables' ?| tests.phase3_tables())),
  'the account export holds no household tasks');

-- ---------------------------------------------------------------------------
-- Household deletion (FR3-PRIV-2)
-- ---------------------------------------------------------------------------
reset role;
select ok(
  (select bool_and(v::bigint > 0) from jsonb_each_text(tests.phase3_rows('00000000-0000-0000-0000-00000000000a')) e(k, v)),
  'household A has a row in every Phase 3 table before deletion');

select private.erase_household('00000000-0000-0000-0000-00000000000a');

select is(
  (select coalesce(sum(v::bigint), 0) from jsonb_each_text(tests.phase3_rows('00000000-0000-0000-0000-00000000000a')) e(k, v)),
  0::numeric, 'no Phase 3 row of the household remains');
select ok(
  (select bool_and(v::bigint > 0) from jsonb_each_text(tests.phase3_rows('00000000-0000-0000-0000-00000000000b')) e(k, v)),
  'household B keeps all of its Phase 3 rows');
select is(
  (select count(*)::int from public.task_occurrences o
   where not exists (select 1 from public.tasks t where t.id = o.task_id)),
  0, 'no occurrence outlives its chore');
select is(
  (select count(*)::int from public.task_template_items i
   where not exists (select 1 from public.task_templates t where t.id = i.template_id)),
  0, 'no template item outlives its template');

-- ---------------------------------------------------------------------------
-- Account deletion and rotations (FR3-PRIV-2)
-- ---------------------------------------------------------------------------
-- In B: a rotation of B1 and B2; one of all three, starting with B2; and a deleted one.
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
insert into public.tasks (id, household_id, title, assignee_user_id, due_date, repeat, rotation_user_ids) values
  ('bbbbbbbb-8888-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'Pair', null,
   '2026-12-01', '{"freq": "daily"}',
   array['bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002']::uuid[]),
  ('bbbbbbbb-8888-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b', 'Trio',
   'bbbbbbbb-0000-0000-0000-000000000002', '2026-12-01', '{"freq": "daily"}',
   array['bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002',
         'bbbbbbbb-0000-0000-0000-000000000003']::uuid[]),
  ('bbbbbbbb-8888-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b', 'Gone', null,
   '2026-12-01', '{"freq": "daily"}',
   array['bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002']::uuid[]);
update public.tasks set deleted_at = now() where id = 'bbbbbbbb-8888-0000-0000-000000000003';
reset role;
create temp table versions_before as select id, version from public.tasks;

select private.erase_user('bbbbbbbb-0000-0000-0000-000000000002');

select is(
  (select array[rotation_user_ids::text, assignee_user_id::text] from public.tasks
   where id = 'bbbbbbbb-8888-0000-0000-000000000001'),
  array[null, 'bbbbbbbb-0000-0000-0000-000000000001'],
  'a rotation left with one member becomes their chore');
select is(
  (select array[rotation_user_ids::text, assignee_user_id::text] from public.tasks
   where id = 'bbbbbbbb-8888-0000-0000-000000000002'),
  array['{bbbbbbbb-0000-0000-0000-000000000001,bbbbbbbb-0000-0000-0000-000000000003}', null],
  'a longer rotation carries on without them');
select ok(
  (select bool_and(t.version > b.version) from public.tasks t join versions_before b using (id)
   where t.id in ('bbbbbbbb-8888-0000-0000-000000000001', 'bbbbbbbb-8888-0000-0000-000000000002')),
  'the change syncs to devices');
select is(
  (select count(*)::int from public.tasks t, unnest(t.rotation_user_ids) m
   where m not in (select id from auth.users)),
  0, 'no rotation names a deleted user, deleted chores included');

-- The registry's coverage checks single columns only. An array of user IDs needs its own step
-- in account deletion, like this migration's: a new one fails here until it has one.
select is(
  array(select format('%s.%s', c.table_name, c.column_name) from information_schema.columns c
        join information_schema.tables t
          on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
        where c.table_schema = 'public' and c.data_type = 'ARRAY' and c.udt_name = '_uuid'
        order by 1),
  array['tasks.rotation_user_ids'], 'the only array of user IDs is a rotation, which deletion covers');

select * from finish();
rollback;
