-- SR3-M1 (#411), spec section 2.1: an account is an active member of at most one household.
--
-- create_household and accept_invitation checked for another active membership without a lock
-- on the caller, so two overlapping calls by one user both saw none and both joined. Now:
--
-- 1. Each takes a per-user advisory lock first, so the second call waits for the first to
--    commit and then fails its existing check with the error the app already shows:
--    create_household raises hint `household.already_member`, accept_invitation returns
--    `in_other_household`. complete_onboarding calls create_household, so it's covered.
-- 2. A partial unique index makes a second active membership impossible whatever the path.
--    The RPCs turn a violation of it into the same answers as in 1.

-- An account with two active memberships today would make the index fail with its user ID in
-- the error. Say what to do instead, without the ID.
do $$
declare
  duplicated integer;
begin
  select count(*) into duplicated from (
    select m.user_id from public.household_members m
    where m.status = 'active' and m.deleted_at is null
    group by m.user_id having count(*) > 1
  ) d;
  if duplicated > 0 then
    raise exception '% account(s) are active in more than one household; resolve them before this migration (SR3-M1, #411)',
      duplicated;
  end if;
end;
$$;

create unique index household_members_one_active on public.household_members (user_id)
  where status = 'active' and deleted_at is null;

-- Serializes the calls that can make the caller an active member somewhere. Held to the end
-- of the transaction. Lock order: this lock, then any household or invitation row.
create function private.lock_membership(member uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('household_member:' || member::text, 0));
$$;

revoke all on function private.lock_membership(uuid) from public;

-- Unchanged from 20261108100000_households.sql apart from the lock and the index's error.
create or replace function public.create_household(
  name text,
  region text,
  locale text,
  unit_system text,
  timezone text,
  week_start smallint
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  new_household_id uuid;
begin
  if caller is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  perform private.lock_membership(caller);

  if exists (
    select 1 from public.household_members m
    where m.user_id = caller and m.status = 'active' and m.deleted_at is null
  ) then
    raise exception 'already a member of a household' using errcode = 'P0001',
      hint = 'household.already_member';
  end if;

  if not exists (select 1 from pg_catalog.pg_timezone_names t where t.name = timezone) then
    raise exception 'unknown timezone' using errcode = '22023', hint = 'household.invalid_timezone';
  end if;

  insert into public.households (name, region, locale, unit_system, timezone, week_start)
  values (name, region, locale, unit_system, timezone, week_start)
  returning id into new_household_id;

  begin
    insert into public.household_members (household_id, user_id, role)
    values (new_household_id, caller, 'parent');
  exception when unique_violation then
    raise exception 'already a member of a household' using errcode = 'P0001',
      hint = 'household.already_member';
  end;

  update public.profiles set active_household_id = new_household_id where id = caller;

  return new_household_id;
end;
$$;

-- Unchanged from 20261111120000_invitation_rpcs.sql apart from the lock and the index's error.
create or replace function public.accept_invitation(code text default null, token text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  found record;
  invite public.invitations;
begin
  -- Before resolving, so the check for another household sees any join that won the race.
  if caller is not null then
    perform private.lock_membership(caller);
  end if;

  select * into found from private.resolve_invitation(code, token);
  if found.status <> 'ok' then
    return jsonb_build_object('status', found.status);
  end if;

  -- Serialize acceptances into one household, then check again under the lock.
  select i.* into invite from public.invitations i where i.id = found.invitation_id;
  perform 1 from public.households h where h.id = invite.household_id for update;
  perform 1 from public.invitations i where i.id = invite.id for update;
  select * into found from private.resolve_invitation(code, token);
  if found.status <> 'ok' then
    return jsonb_build_object('status', found.status);
  end if;

  begin
    insert into public.household_members (household_id, user_id, role)
    values (invite.household_id, caller, invite.role)
    on conflict on constraint household_members_pkey do update
      set role = excluded.role, status = 'active', joined_at = now(), deleted_at = null;
  exception when unique_violation then
    return jsonb_build_object('status', 'in_other_household');
  end;

  update public.invitations
  set accepted_by = caller, accepted_at = now()
  where id = invite.id;

  update public.profiles set active_household_id = invite.household_id where id = caller;

  return jsonb_build_object(
    'status', 'ok', 'household_id', invite.household_id, 'role', invite.role,
    'created_at', invite.created_at);
end;
$$;
