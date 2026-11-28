-- K-03, FR3-CHK-7, FR3-PAY-2, NFR3-SEC-1: saved task templates are Premium and parents only,
-- enforced by the server; they're hidden on a lapse but kept and exported; items stay in their
-- template's household; another household can't reach them; and a checklist names either a
-- starter template or a saved one.
begin;
create extension if not exists pgtap with schema extensions;

select plan(15);

create schema tests;
grant usage on schema tests to anon, authenticated;

create function tests.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Household A (Premium: two parents, a family member, a caregiver) and household B (Free).
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a-parent@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'a-partner@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'a-family@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'a-caregiver@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b-parent@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1);

insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000003', 'family'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000004', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id = '00000000-0000-0000-0000-00000000000a';

reset role;
select ok(
  (select count(*) from private.export_registry
   where table_name in ('public.task_templates'::regclass, 'public.task_template_items'::regclass)
     and scope = 'household') = 2,
  'templates and their items are in the household export (FR3-PRIV-1)');

-- ---------------------------------------------------------------------------
-- Free is refused by the server (FR3-PAY-2)
-- ---------------------------------------------------------------------------
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
select throws_ok(
  $$insert into public.task_templates (household_id, name) values ('00000000-0000-0000-0000-00000000000b', 'Weekend')$$,
  '42501', null, 'a free household cannot save a template');

-- ---------------------------------------------------------------------------
-- A Premium parent saves and applies one (FR3-CHK-7)
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$insert into public.task_templates (id, household_id, name, created_by) values
    ('aaaaaaaa-4444-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Weekend away',
     'aaaaaaaa-0000-0000-0000-000000000002')$$,
  'a Premium parent saves a template');
select is(
  (select created_by from public.task_templates where id = 'aaaaaaaa-4444-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'the server records who saved it');
select lives_ok(
  $$insert into public.task_template_items (household_id, template_id, position, title, template_item_id, due_offset_days) values
    ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 0, 'Pack the car', null, 0),
    ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 1, null,
     'checklist_item.newborn.agree_visitors', null)$$,
  'items keep a title or a starter item ID, and an offset or Anytime');
select throws_ok(
  $$insert into public.task_template_items (household_id, template_id, position, title, template_item_id, due_offset_days) values
    ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 2, null, null, null)$$,
  '23514', null, 'an item needs a title or a starter item ID');
select lives_ok(
  $$insert into public.checklists (id, household_id, saved_template_id, anchor_date) values
    ('aaaaaaaa-5555-0000-0000-000000000009', '00000000-0000-0000-0000-00000000000a',
     'aaaaaaaa-4444-0000-0000-000000000001', '2026-11-30')$$,
  'applying a template starts a checklist that names it (R3-CHK-2)');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, saved_template_id, anchor_date) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'checklist.newborn.first_weeks',
     'aaaaaaaa-4444-0000-0000-000000000001', '2026-11-30')$$,
  '23514', null, 'a checklist names one template, not both');

-- ---------------------------------------------------------------------------
-- Helpers, other households and a lapse
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000004');
select is_empty($$select id from public.task_templates$$, 'a caregiver reads no templates (T12)');
select throws_ok(
  $$insert into public.task_templates (household_id, name) values ('00000000-0000-0000-0000-00000000000a', 'Mine')$$,
  '42501', null, 'a caregiver cannot save a template');

select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
select is_empty($$select id from public.task_templates$$, 'household B reads none of A''s templates');
select is_empty($$select id from public.task_template_items$$, 'household B reads none of A''s items');
select throws_ok(
  $$insert into public.task_template_items (household_id, template_id, position, title) values
    ('00000000-0000-0000-0000-00000000000b', 'aaaaaaaa-4444-0000-0000-000000000001', 5, 'Sneaky')$$,
  '42501', null, 'household B cannot add to A''s template');

reset role;
update public.household_entitlements set tier = 'free'
where household_id = '00000000-0000-0000-0000-00000000000a';
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is_empty($$select id from public.task_templates$$, 'a lapse hides templates (FR3-CHK-7)');
reset role;
select is(
  (select count(*)::integer from public.task_template_items where template_id = 'aaaaaaaa-4444-0000-0000-000000000001'),
  2, 'and keeps them');

select * from finish();
rollback;
