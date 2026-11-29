-- L-09 (#362), NFR3-SEC-1: cases the Phase 3 security review added (docs/security/phase3-review.md).
--
-- 1. Saved templates are isolated by household even when both households are on Premium. The
--    template test's other household is Free, so its refusals there come from the Premium gate,
--    not from household isolation.
-- 2. SR3-H1 (#410): the row triggers check the caller's role in the household_id the client sends,
--    and only then does the sync trigger put the row's own household back. A caregiver who is also
--    a parent in a second household (possible through SR3-M1, #411) passes the parent-only rules by
--    sending that household's ID. Those cases are marked TODO until #410 is fixed: they fail
--    today, and pgTAP reports them without failing the run. Each has a control case without the
--    trick, which must pass now.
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

-- Household A (Premium): parent P, caregiver C. Household B (Premium): parent Q. Household X:
-- C is also its parent, the state SR3-M1's race leaves (inserted directly here).
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a-parent@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'a-caregiver@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b-parent@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1),
  ('00000000-0000-0000-0000-00000000000c', 'Household X', 'US', 'en-US', 'us_customary', 'America/New_York', 7);

insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000004', 'caregiver'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-000000000004', 'parent');
update public.household_entitlements set tier = 'premium'
where household_id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');

-- P's rows in A: a template with one item, a shared task of P's, a private task for C, a shared
-- chore with one open occurrence of P's, and a shared event.
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.task_templates (id, household_id, name) values
  ('aaaaaaaa-4444-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Weekend away');
insert into public.task_template_items (household_id, template_id, position, title) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-4444-0000-0000-000000000001', 0, 'Pack the car');
insert into public.tasks (id, household_id, title, shared, assignee_user_id, due_date, repeat) values
  ('aaaaaaaa-7777-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Shared', true,
   'aaaaaaaa-0000-0000-0000-000000000001', null, null),
  ('aaaaaaaa-7777-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'For C', false,
   'aaaaaaaa-0000-0000-0000-000000000004', null, null),
  ('aaaaaaaa-7777-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'Bins', true,
   'aaaaaaaa-0000-0000-0000-000000000001', '2026-12-01', '{"freq": "daily"}');
insert into public.task_occurrences (id, household_id, task_id, original_date, assignee_user_id) values
  ('aaaaaaaa-9999-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-7777-0000-0000-000000000003', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001');
insert into public.events (id, household_id, title, starts_at, ends_at, shared) values
  ('aaaaaaaa-8888-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Swimming',
   '2026-12-01 09:00+00', '2026-12-01 10:00+00', true);

-- ---------------------------------------------------------------------------
-- 1. Templates: a Premium parent of another household reaches nothing (NFR3-SEC-1)
-- ---------------------------------------------------------------------------
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
select is_empty($$select id from public.task_templates$$,
  'a Premium parent of household B reads none of A''s templates');
select is_empty($$select id from public.task_template_items$$,
  'a Premium parent of household B reads none of A''s template items');
select is_empty(
  $$update public.task_templates set name = 'Hacked' where id = 'aaaaaaaa-4444-0000-0000-000000000001' returning id$$,
  'a Premium parent of household B cannot rename A''s template');
select is_empty(
  $$delete from public.task_templates where id = 'aaaaaaaa-4444-0000-0000-000000000001' returning id$$,
  'a Premium parent of household B cannot delete A''s template');
select is_empty(
  $$delete from public.task_template_items where template_id = 'aaaaaaaa-4444-0000-0000-000000000001' returning id$$,
  'a Premium parent of household B cannot delete A''s template items');
select throws_ok(
  $$insert into public.task_template_items (household_id, template_id, position, title) values
    ('00000000-0000-0000-0000-00000000000b', 'aaaaaaaa-4444-0000-0000-000000000001', 1, 'Sneaky')$$,
  '23514', null, 'a Premium parent of household B cannot add an item to A''s template');

reset role;
select ok(
  (select name = 'Weekend away' from public.task_templates where id = 'aaaaaaaa-4444-0000-0000-000000000001')
  and (select count(*) = 1 from public.task_template_items where template_id = 'aaaaaaaa-4444-0000-0000-000000000001'),
  'A''s template and its item are unchanged');

-- ---------------------------------------------------------------------------
-- 2. SR3-H1 (#410): a helper's role is checked in the household the client sends
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000004');

select throws_ok(
  $$update public.tasks set title = 'Edited' where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'control: a caregiver cannot edit a parent''s task');
select throws_ok(
  $$update public.task_occurrences set skipped = true where id = 'aaaaaaaa-9999-0000-0000-000000000001'$$,
  '42501', null, 'control: a caregiver cannot skip a parent''s occurrence');
select throws_ok(
  $$update public.events set title = 'Edited' where id = 'aaaaaaaa-8888-0000-0000-000000000001'$$,
  '42501', null, 'control: a caregiver cannot edit a parent''s shared event');

select todo('SR3-H1 (#410): role checked in the client-sent household', 5);
select throws_ok(
  $$update public.tasks set title = 'Edited', household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot edit a parent''s task by sending their other household''s ID');
select throws_ok(
  $$update public.tasks set shared = true, household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000002'$$,
  '42501', null, 'a caregiver cannot share a private task by sending their other household''s ID');
select throws_ok(
  $$update public.tasks set deleted_at = now(), household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-7777-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot delete a parent''s task by sending their other household''s ID');
select throws_ok(
  $$update public.task_occurrences set skipped = true, household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-9999-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot skip a parent''s occurrence by sending their other household''s ID');
select throws_ok(
  $$update public.events set title = 'Edited', household_id = '00000000-0000-0000-0000-00000000000c'
    where id = 'aaaaaaaa-8888-0000-0000-000000000001'$$,
  '42501', null, 'a caregiver cannot edit a parent''s shared event by sending their other household''s ID');

select * from finish();
rollback;
