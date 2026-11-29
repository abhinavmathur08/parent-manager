-- SR3-M1 (#411), spec section 2.1: two overlapping joins by one account leave it active in one
-- household, and the losing call gets the answer the app already shows.
--
-- Like ai_import_concurrency.test.sql, this commits its fixtures, because the competing calls
-- run on their own connections (dblink) and must see them, and deletes everything at the end.
-- Errors in the race are caught and reported as failed tests, so the cleanup still runs.
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

-- U and V have no household yet. B's parent invites V.
insert into auth.users (id, email, aud, role) values
  ('dace0000-0000-0000-0000-000000000001', 'race-u@example.test', 'authenticated', 'authenticated'),
  ('dace0000-0000-0000-0000-000000000002', 'race-v@example.test', 'authenticated', 'authenticated'),
  ('dace0000-0000-0000-0000-000000000003', 'race-b@example.test', 'authenticated', 'authenticated');
insert into public.households (id, name, region, locale, unit_system, timezone, week_start) values
  ('00000000-0000-0000-0000-0000000000ad', 'Race B', 'US', 'en-US', 'us_customary', 'America/Chicago', 7);
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000ad', 'dace0000-0000-0000-0000-000000000003', 'parent');

create temp table race_invite (code text);
create temp table race_results (name text primary key, value text);

do $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', 'dace0000-0000-0000-0000-000000000003', 'role', 'authenticated')::text, true);
  insert into race_invite
  select public.create_invitation('00000000-0000-0000-0000-0000000000ad', 'parent') ->> 'code';
  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- Runs a call as a member on connection `conn`, which stays open.
create function pg_temp.connect_as(conn text, member uuid) returns void language plpgsql as $$
begin
  perform extensions.dblink_connect(conn, format(
    'host=%s port=%s dbname=%s user=postgres password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), coalesce(inet_server_port(), 5432),
    current_database()));
  perform * from extensions.dblink(conn, format(
    'select set_config(%L, %L, false)', 'request.jwt.claims',
    json_build_object('sub', member, 'role', 'authenticated')::text)) as t(r text);
  perform extensions.dblink_exec(conn, 'set role authenticated');
end;
$$;

-- Connection `first` makes the call and holds its transaction open; `second` makes its call,
-- then `first` commits. Records what `second` got back (or its error) under `label`.
create function pg_temp.race(label text, member uuid, first_call text, second_call text)
returns void language plpgsql as $$
declare
  got text;
begin
  perform pg_temp.connect_as('first', member);
  perform pg_temp.connect_as('second', member);
  perform extensions.dblink_exec('first', 'begin');
  perform * from extensions.dblink('first', first_call) as t(r text);
  perform extensions.dblink_send_query('second', second_call);
  perform pg_sleep(0.5);
  perform extensions.dblink_exec('first', 'commit');
  begin
    select r into got from extensions.dblink_get_result('second') as t(r text);
  exception when others then
    got := 'error: ' || sqlerrm;
  end;
  insert into race_results values (label, got);
  perform extensions.dblink_disconnect('first');
  perform extensions.dblink_disconnect('second');
exception when others then
  insert into race_results values (label, 'race failed: ' || sqlerrm) on conflict (name) do nothing;
  perform extensions.dblink_disconnect(name)
  from unnest(extensions.dblink_get_connections()) as name;
end;
$$;

-- 1. Two create_household calls by U.
do $$ begin perform pg_temp.race('two creates', 'dace0000-0000-0000-0000-000000000001',
  $q$select public.create_household('Race U1', 'US', 'en-US', 'us_customary', 'America/Chicago', 7::smallint)::text$q$,
  $q$select public.create_household('Race U2', 'US', 'en-US', 'us_customary', 'America/Chicago', 7::smallint)::text$q$); end $$;

-- 2. create_household and accept_invitation by V.
do $$ begin perform pg_temp.race('create then accept', 'dace0000-0000-0000-0000-000000000002',
  $q$select public.create_household('Race V', 'US', 'en-US', 'us_customary', 'America/Chicago', 7::smallint)::text$q$,
  format('select public.accept_invitation(%L)::text', (select code from race_invite))); end $$;

select plan(4);

select is(
  (select count(*)::int from public.household_members
   where user_id = 'dace0000-0000-0000-0000-000000000001' and status = 'active' and deleted_at is null),
  1, 'two overlapping create_household calls leave the account active in one household');
select matches(
  (select value from race_results where name = 'two creates'),
  '^error: already a member of a household',
  'the losing create_household gets the already-a-member error the app handles');

select is(
  (select count(*)::int from public.household_members
   where user_id = 'dace0000-0000-0000-0000-000000000002' and status = 'active' and deleted_at is null),
  1, 'create_household overlapping accept_invitation leaves the account active in one household');
select is(
  (select case when value like '{%' then value::jsonb ->> 'status' else value end
   from race_results where name = 'create then accept'),
  'in_other_household', 'the losing accept_invitation answers in_other_household');

select * from finish();

-- Clean up everything the race created.
create temp table race_households as
select distinct household_id as id from public.household_members
where user_id in ('dace0000-0000-0000-0000-000000000001', 'dace0000-0000-0000-0000-000000000002',
                  'dace0000-0000-0000-0000-000000000003');
delete from public.households where id in (select id from race_households);
delete from private.storage_purge_queue where prefix in (select id::text || '/' from race_households);
delete from public.invite_attempts where user_id in ('dace0000-0000-0000-0000-000000000001',
  'dace0000-0000-0000-0000-000000000002', 'dace0000-0000-0000-0000-000000000003');
delete from auth.users where id in ('dace0000-0000-0000-0000-000000000001',
  'dace0000-0000-0000-0000-000000000002', 'dace0000-0000-0000-0000-000000000003');
