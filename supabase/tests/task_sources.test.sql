-- X-01, R3-LINK-1, FR3-LINK-6: a task's source is a link, not a foreign key. Deleting the plan
-- entry or list item it was made from leaves the task, and completing the task leaves the item
-- as it was. Another household's members can't read or write a task made from a source.
begin;
create extension if not exists pgtap with schema extensions;

select plan(9);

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
  ('aaaaaaaa-0000-0000-0000-000000000001', 'p1@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b1@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'US', 'en-US', 'us_customary', 'America/New_York', 7);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');

insert into public.plan_entries (id, household_id, date, slot, free_text, servings) values
  ('aaaaaaaa-3333-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', current_date, 'dinner', 'Lasagne', 2);
insert into public.grocery_lists (id, household_id, week_start) values
  ('aaaaaaaa-4444-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', current_date);
insert into public.grocery_items (id, household_id, list_id, ingredient_id, dimension, quantity_base, origin) values
  ('aaaaaaaa-5555-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 'ingredient.milk', 'volume', 2000, 'manual'),
  ('aaaaaaaa-5555-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 'ingredient.eggs', 'count', 6, 'manual');

-- A parent makes tasks from the plan entry and both list items (FR3-LINK-1).
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$insert into public.tasks (id, household_id, title, due_date, source_kind, source_id) values
    ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Lasagne', current_date,
     'source.plan_entry', 'aaaaaaaa-3333-0000-0000-000000000001'),
    ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', '2 L milk', null,
     'source.grocery_item', 'aaaaaaaa-5555-0000-0000-000000000001'),
    ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', '6 eggs', null,
     'source.grocery_item', 'aaaaaaaa-5555-0000-0000-000000000002')$$,
  'a parent makes tasks linked to a plan entry and list items');
select throws_ok(
  $$insert into public.tasks (id, household_id, title, source_kind) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'Half a link', 'source.plan_entry')$$,
  '23514', null, 'a source needs both its kind and its ID');

-- Deleting the sources leaves the tasks and their links (R3-LINK-1).
update public.plan_entries set deleted_at = now() where id = 'aaaaaaaa-3333-0000-0000-000000000001';
update public.grocery_items set deleted_at = now() where id = 'aaaaaaaa-5555-0000-0000-000000000001';
select results_eq(
  $$select source_id from public.tasks where deleted_at is null and id in
    ('aaaaaaaa-7777-0000-0000-000000000001', 'aaaaaaaa-7777-0000-0000-000000000002') order by id$$,
  array['aaaaaaaa-3333-0000-0000-000000000001'::uuid, 'aaaaaaaa-5555-0000-0000-000000000001'::uuid],
  'deleting a source leaves its task and the link');

-- Completing a task leaves its list item unchecked (FR3-LINK-6).
update public.tasks set done = true where id = 'aaaaaaaa-7777-0000-0000-000000000003';
select is(
  (select checked from public.grocery_items where id = 'aaaaaaaa-5555-0000-0000-000000000002'),
  false, 'completing a task made from a list item doesn''t check the item off');
select is(
  (select done from public.tasks where id = 'aaaaaaaa-7777-0000-0000-000000000003'),
  true, 'the task is done');

-- Household isolation: another household can't read, change or delete these tasks.
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
select is_empty(
  $$select id from public.tasks where source_kind is not null$$,
  'another household reads no task made from a source');
select is_empty(
  $$update public.tasks set title = 'Mine' where id = 'aaaaaaaa-7777-0000-0000-000000000002' returning id$$,
  'and can''t change one');
select throws_ok(
  $$insert into public.tasks (id, household_id, title, source_kind, source_id) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'Into A', 'source.grocery_item',
     'aaaaaaaa-5555-0000-0000-000000000002')$$,
  '42501', null, 'or add one to it');
select is_empty(
  $$update public.tasks set deleted_at = now() where id = 'aaaaaaaa-7777-0000-0000-000000000001' returning id$$,
  'or delete one');

select * from finish();
rollback;
