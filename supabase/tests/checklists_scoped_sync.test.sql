-- SR3-L3 (#414), R3-ACC-3, NFR3-OFF-3, T11: checklists and dismissed suggestions are scoped
-- (C-01.3), so visible_ids answers for them, and a parent changed to family member or caregiver
-- sees none of their IDs, which drops the rows from their device.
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

-- Household A (Premium, so a parent can be made a helper) with parents P1 and P2.
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a-parent@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'a-partner@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7);

insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id = '00000000-0000-0000-0000-00000000000a';

select ok(
  exists (select 1 from private.scoped_sync_tables where table_name = 'public.checklists'::regclass),
  'checklists are scoped (SR3-L3)');
select ok(
  exists (select 1 from private.scoped_sync_tables
          where table_name = 'public.checklist_dismissals'::regclass),
  'dismissed suggestions are scoped (SR3-L3)');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.checklists (id, household_id, template_id, anchor_date) values
  ('aaaaaaaa-5555-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'checklist.expecting.hospital_bag', '2027-03-01');
insert into public.checklist_dismissals (id, household_id, template_id) values
  ('aaaaaaaa-6666-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'checklist.expecting.paperwork');

-- Both parents see them.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select is(
  public.visible_ids('checklists', '00000000-0000-0000-0000-00000000000a'),
  array['aaaaaaaa-5555-0000-0000-000000000001'::uuid],
  'a parent sees the household''s checklists');
select is(
  public.visible_ids('checklist_dismissals', '00000000-0000-0000-0000-00000000000a'),
  array['aaaaaaaa-6666-0000-0000-000000000001'::uuid],
  'a parent sees its dismissed suggestions');

-- P1 makes P2 a family member: P2 sees neither, so their device drops both.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.change_member_role('00000000-0000-0000-0000-00000000000a',
    'aaaaaaaa-0000-0000-0000-000000000002', 'family')$$,
  'a parent makes their partner a family member');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select is(
  public.visible_ids('checklists', '00000000-0000-0000-0000-00000000000a'),
  '{}'::uuid[], 'a parent made a family member sees no checklist IDs (SR3-L3)');
select is(
  public.visible_ids('checklist_dismissals', '00000000-0000-0000-0000-00000000000a'),
  '{}'::uuid[], 'nor dismissed suggestions');

-- Or a caregiver: the same.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.change_member_role('00000000-0000-0000-0000-00000000000a',
    'aaaaaaaa-0000-0000-0000-000000000002', 'caregiver')$$,
  'a parent makes the family member a caregiver');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select is(
  public.visible_ids('checklists', '00000000-0000-0000-0000-00000000000a'),
  '{}'::uuid[], 'a caregiver sees no checklist IDs');

-- The remaining parent still sees them.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is(
  public.visible_ids('checklists', '00000000-0000-0000-0000-00000000000a'),
  array['aaaaaaaa-5555-0000-0000-000000000001'::uuid],
  'the remaining parent still sees the checklist');

select * from finish();
rollback;
