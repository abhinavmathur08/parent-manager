-- SR3-M1 (#411), spec section 2.1: an account is an active member of at most one household.
-- The race itself, on two connections, is in one_active_household_race.test.sql.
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

-- Whether this transaction holds the per-user membership lock for a member.
create function tests.holds_member_lock(member uuid) returns boolean language sql as $$
  select exists (
    select 1 from pg_locks l
    cross join (select hashtextextended('household_member:' || member::text, 0) as k) key
    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
      and l.classid = ((key.k >> 32) & 4294967295)::bigint::oid
      and l.objid = (key.k & 4294967295)::bigint::oid
      and l.objsubid = 1);
$$;
grant execute on function tests.holds_member_lock(uuid) to authenticated;

-- U is a parent of A. V has no household. W has an invitation to B.
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'u@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'v@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'w@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b-parent@example.test', 'authenticated', 'authenticated');

insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-00000000000a', 'Household A', 'US', 'en-US', 'us_customary', 'America/New_York', 7),
  ('00000000-0000-0000-0000-00000000000b', 'Household B', 'GB', 'en-GB', 'metric', 'Europe/London', 1);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent'),
  ('00000000-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'parent');

-- ---------------------------------------------------------------------------
-- The index
-- ---------------------------------------------------------------------------
select has_index('public', 'household_members', 'household_members_one_active',
  'household_members has the one-active-membership index');

select throws_ok(
  $$insert into public.household_members (household_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent')$$,
  '23505', null, 'a second active membership for the same account is refused');

select lives_ok(
  $$insert into public.household_members (household_id, user_id, role, status) values
    ('00000000-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000001', 'parent', 'left')$$,
  'a past membership elsewhere is allowed beside the active one');

select throws_ok(
  $$update public.household_members set status = 'active'
    where household_id = '00000000-0000-0000-0000-00000000000b'
      and user_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  '23505', null, 'a past membership cannot become active while another one is');

-- ---------------------------------------------------------------------------
-- The RPCs lock the caller and keep the answers the app knows
-- ---------------------------------------------------------------------------
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select throws_ok(
  $$select public.create_household('Two', 'US', 'en-US', 'us_customary', 'America/New_York', 7::smallint)$$,
  'P0001', 'already a member of a household', 'create_household still refuses a member of another household');
select tests.as_user('aaaaaaaa-0000-0000-0000-000000000002');
select isnt(
  public.create_household('V home', 'US', 'en-US', 'us_customary', 'America/New_York', 7::smallint),
  null, 'an account with no household can still create one');
select ok(tests.holds_member_lock('aaaaaaaa-0000-0000-0000-000000000002'),
  'create_household locks the caller');

-- B's parent invites W.
select tests.as_user('bbbbbbbb-0000-0000-0000-000000000001');
reset role;
create temp table invite on commit drop as
select public.create_invitation('00000000-0000-0000-0000-00000000000b', 'parent') as data;
grant select on invite to authenticated;

select tests.as_user('aaaaaaaa-0000-0000-0000-000000000003');
select is(
  public.accept_invitation((select data ->> 'code' from invite)) ->> 'status', 'ok',
  'an account with no household can still accept an invitation');
select ok(tests.holds_member_lock('aaaaaaaa-0000-0000-0000-000000000003'),
  'accept_invitation locks the caller');

reset role;
select is(
  (select count(*)::int from public.household_members
   where status = 'active' and deleted_at is null
     and user_id in ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002',
                     'aaaaaaaa-0000-0000-0000-000000000003')),
  3, 'each account is active in exactly one household');

select * from finish();
rollback;
