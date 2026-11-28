-- K-02.1, FR3-CHK-3, R3-CHK-2, NFR3-SEC-1: checklists are isolated per household; only parents
-- start or read them (T11), even on Premium; the server stamps who started one; a checklist keeps
-- its template; and the table syncs and is registered for export and deletion.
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

select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
insert into public.checklists (id, household_id, template_id, anchor_date) values
  ('bbbbbbbb-5555-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b',
   'checklist.newborn.first_weeks', '2026-11-30');

-- ---------------------------------------------------------------------------
-- Structure (R3-CHK-2): the template, the anchor and who started it, nothing else about the stage.
-- ---------------------------------------------------------------------------
reset role;
select columns_are('public', 'checklists', array[
  'id', 'household_id', 'template_id', 'anchor_date', 'started_by', 'version', 'created_at',
  'updated_at', 'deleted_at', 'saved_template_id'
], 'a checklist stores only its template, anchor and starter (R3-CHK-2)');
select has_trigger('public', 'checklists', 'sync_before_update', 'checklists sync (NFR3-OFF-1)');
select ok(
  exists (select 1 from private.export_registry
          where table_name = 'public.checklists'::regclass and scope = 'household'),
  'checklists are in the household export (FR3-PRIV-1)');
select ok(
  exists (select 1 from private.deletion_registry
          where table_name = 'public.checklists'::regclass and column_name = 'started_by'
            and action = 'set_null'),
  'account deletion clears who started a checklist (FR3-PRIV-2)');

-- ---------------------------------------------------------------------------
-- A parent starts one (FR3-CHK-3)
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date, started_by) values
    ('aaaaaaaa-5555-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
     'checklist.expecting.hospital_bag', '2027-03-01', 'aaaaaaaa-0000-0000-0000-000000000002')$$,
  'a parent starts a checklist');
select is(
  (select started_by from public.checklists where id = 'aaaaaaaa-5555-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'the server records who started it, not the client');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'Hospital bag', '2027-03-01')$$,
  '23514', null, 'a checklist names a template ID, never text');
select throws_ok(
  $$update public.checklists set template_id = 'checklist.newborn.first_weeks'
    where id = 'aaaaaaaa-5555-0000-0000-000000000001'$$,
  '23514', 'a checklist keeps its template', 'a checklist keeps its template');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select isnt_empty(
  $$select id from public.checklists where id = 'aaaaaaaa-5555-0000-0000-000000000001'$$,
  'the other parent sees it');

-- ---------------------------------------------------------------------------
-- Helpers neither see nor start checklists, even on Premium (spec section 2, T11)
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000003');
select is_empty(
  $$select id from public.checklists where household_id = '00000000-0000-0000-0000-00000000000a'$$,
  'a family member reads no checklists');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'checklist.newborn.first_weeks', '2026-11-30')$$,
  '42501', null, 'a family member cannot start a checklist');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000004');
select is_empty(
  $$select id from public.checklists where household_id = '00000000-0000-0000-0000-00000000000a'$$,
  'a caregiver reads no checklists');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'checklist.newborn.first_weeks', '2026-11-30')$$,
  '42501', null, 'a caregiver cannot start a checklist');

-- ---------------------------------------------------------------------------
-- Isolation (NFR3-SEC-1)
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is_empty(
  $$select id from public.checklists where household_id = '00000000-0000-0000-0000-00000000000b'$$,
  'a parent cannot read household B''s checklists');
select is_empty(
  $$update public.checklists set anchor_date = '2026-01-01'
    where household_id = '00000000-0000-0000-0000-00000000000b' returning id$$,
  'a parent cannot edit household B''s checklists');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000b', 'checklist.newborn.first_weeks', '2026-11-30')$$,
  '42501', null, 'a parent cannot start a checklist in household B');
select throws_ok(
  $$insert into public.checklists (id, household_id, template_id, anchor_date) values
    ('bbbbbbbb-5555-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
     'checklist.newborn.first_weeks', '2026-11-30')$$,
  '23505', null, 'a parent cannot take over household B''s checklist by its ID');

select * from finish();
rollback;
