-- K-02.2, FR3-CHK-2, NFR3-SEC-1: dismissed checklist suggestions are isolated per household,
-- parents only (even on Premium), one row per household and template, stamped by the server, and
-- synced and registered for export and deletion.
begin;
create extension if not exists pgtap with schema extensions;

select plan(11);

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
insert into public.checklist_dismissals (id, household_id, template_id) values
  ('bbbbbbbb-6666-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b',
   'checklist.newborn.first_weeks');

reset role;
select has_trigger('public', 'checklist_dismissals', 'sync_before_update', 'dismissals sync');
select ok(
  exists (select 1 from private.export_registry
          where table_name = 'public.checklist_dismissals'::regclass and scope = 'household')
  and exists (select 1 from private.deletion_registry
              where table_name = 'public.checklist_dismissals'::regclass
                and column_name = 'dismissed_by' and action = 'set_null'),
  'dismissals are exported and cleared with an account (FR3-PRIV-1, FR3-PRIV-2)');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select lives_ok(
  $$insert into public.checklist_dismissals (id, household_id, template_id, dismissed_by) values
    ('aaaaaaaa-6666-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
     'checklist.newborn.first_weeks', 'aaaaaaaa-0000-0000-0000-000000000002')$$,
  'a parent dismisses a suggestion');
select is(
  (select dismissed_by from public.checklist_dismissals where id = 'aaaaaaaa-6666-0000-0000-000000000001'),
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'the server records who dismissed it');
select throws_ok(
  $$insert into public.checklist_dismissals (id, household_id, template_id) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'checklist.newborn.first_weeks')$$,
  '23505', null, 'a template is dismissed once per household');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select isnt_empty(
  $$select id from public.checklist_dismissals where household_id = '00000000-0000-0000-0000-00000000000a'$$,
  'the other parent sees the dismissal');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000004');
select is_empty(
  $$select id from public.checklist_dismissals where household_id = '00000000-0000-0000-0000-00000000000a'$$,
  'a caregiver reads no dismissals');
select throws_ok(
  $$insert into public.checklist_dismissals (id, household_id, template_id) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'checklist.expecting.paperwork')$$,
  '42501', null, 'a caregiver cannot dismiss a suggestion');

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select is_empty(
  $$select id from public.checklist_dismissals where household_id = '00000000-0000-0000-0000-00000000000b'$$,
  'a parent cannot read household B''s dismissals');
select is_empty(
  $$update public.checklist_dismissals set deleted_at = now()
    where household_id = '00000000-0000-0000-0000-00000000000b' returning id$$,
  'a parent cannot change household B''s dismissals');
select throws_ok(
  $$insert into public.checklist_dismissals (id, household_id, template_id) values
    (gen_random_uuid(), '00000000-0000-0000-0000-00000000000b', 'checklist.expecting.paperwork')$$,
  '42501', null, 'a parent cannot dismiss for household B');

select * from finish();
rollback;
