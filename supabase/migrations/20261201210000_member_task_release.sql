-- A-06 (FR3-PRIV-2, spec 3.1 edge cases): when a member leaves, is removed or deletes their
-- account, their open tasks become unassigned and they drop out of chore rotations, and the
-- household's parents get one inbox entry with the count.
--
-- Done tasks and done or skipped occurrences keep the member, shown as "former member"
-- (FR-PRIV-3) until account deletion clears them through the registry.
--
-- Additive: no existing function is replaced except public.delete_account(), whose body is
-- unchanged apart from the release and member_left steps before erase_user(). 20261201200000_rotation_erasure.sql
-- already drops a deleted user from every rotation; this also tells the parents.

-- Releases a member's open tasks in one household. Returns how many tasks changed.
--   - A rotation of three or more carries on without them. A rotation left with one member
--     becomes that member's chore, since a rotation needs two (R3-CHORE-3).
--   - An open task or chore assigned to them becomes unassigned.
--   - An open occurrence assigned to them becomes unassigned, so the chore's turn decides.
-- Runs as a system write (the erasure mode): the task triggers' membership and Premium checks
-- skip, nobody is stamped as the editor, and versions still bump so devices pull the change.
create function private.release_member_tasks(target uuid, member uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  nested constant boolean := private.is_erasing();
  saved text[];
  rotations uuid[];
  assigned uuid[];
  occurrences uuid[];
begin
  if not nested then
    saved := private.begin_erasure();
  end if;

  with changed as (
    update public.tasks t set
      rotation_user_ids = case
        when cardinality(array_remove(t.rotation_user_ids, member)) >= 2
          then array_remove(t.rotation_user_ids, member)
      end,
      assignee_user_id = case
        when cardinality(array_remove(t.rotation_user_ids, member)) >= 2
          then nullif(t.assignee_user_id, member)
        else (array_remove(t.rotation_user_ids, member))[1]
      end
    where t.household_id = target and t.deleted_at is null
      and member = any (t.rotation_user_ids)
    returning t.id
  )
  select coalesce(array_agg(id), '{}') into rotations from changed;

  with changed as (
    update public.tasks t set assignee_user_id = null
    where t.household_id = target and t.deleted_at is null and not t.done
      and t.assignee_user_id = member
    returning t.id
  )
  select coalesce(array_agg(id), '{}') into assigned from changed;

  with changed as (
    update public.task_occurrences o set assignee_user_id = null
    where o.household_id = target and o.deleted_at is null and not o.done and not o.skipped
      and o.assignee_user_id = member
    returning o.task_id
  )
  select coalesce(array_agg(task_id), '{}') into occurrences from changed;

  if not nested then
    perform private.end_erasure(saved);
  end if;

  return (select count(distinct id)::integer
          from unnest(rotations || assigned || occurrences) id);
end;
$$;

revoke all on function private.release_member_tasks(uuid, uuid) from public;

-- Tells the household's active parents, other than the member, how many tasks were released.
-- Inbox only (household_changes): the payload holds a fixed event and a count, never who left
-- or what the tasks are (FR-NOT-9).
create function private.announce_released_tasks(target uuid, member uuid, released integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent record;
begin
  if released <= 0 then
    return;
  end if;
  for parent in
    select m.user_id from public.household_members m
    where m.household_id = target and m.role = 'parent' and m.status = 'active'
      and m.deleted_at is null and m.user_id <> member
  loop
    perform private.enqueue_notification(parent.user_id, target, 'household_changes',
      jsonb_build_object('event', 'member_tasks_unassigned', 'count', released));
  end loop;
end;
$$;

revoke all on function private.announce_released_tasks(uuid, uuid, integer) from public;

-- Leaving or removal (FR-HH-8, FR-HH-12).
create function private.release_departed_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.announce_released_tasks(new.household_id, new.user_id,
    private.release_member_tasks(new.household_id, new.user_id));
  return null;
end;
$$;

revoke all on function private.release_departed_member() from public;

create trigger release_departed_member
  after update of status, deleted_at on public.household_members
  for each row
  when (old.status = 'active' and old.deleted_at is null
    and (new.status <> 'active' or new.deleted_at is not null))
  execute function private.release_departed_member();

-- Account deletion (FR-PRIV-3, FR3-PRIV-2). Unchanged from 20261113180000_data_deletion.sql
-- except that, when the household carries on, the member's tasks are released and its parents
-- told first, and the other active members get the same "member_left" entry as for leaving or
-- removal (decided 2026-11-29). notify_household_change() skips it, as erase_user() runs in
-- erasure mode.
create or replace function public.delete_account()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  preview jsonb;
  target uuid;
begin
  if caller is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  perform private.require_recent_authentication();

  -- Locks the household, so a partner leaving at the same moment can't strand it.
  preview := private.account_deletion_outcome(caller);
  target := (preview ->> 'household_id')::uuid;
  if target is not null then
    perform 1 from public.households h where h.id = target for update;
    preview := private.account_deletion_outcome(caller);
  end if;

  if preview ->> 'outcome' = 'last_parent' then
    raise exception 'the household needs a parent' using errcode = 'P0001',
      hint = 'member.last_parent';
  end if;
  if preview ->> 'outcome' = 'delete_household' then
    perform private.erase_household(target);
  elsif target is not null then
    perform private.announce_released_tasks(target, caller,
      private.release_member_tasks(target, caller));
    perform private.enqueue_notification(m.user_id, target, 'household_changes',
        jsonb_build_object('event', 'member_left'))
      from public.household_members m
      where m.household_id = target and m.status = 'active'
        and m.deleted_at is null and m.user_id <> caller;
  end if;
  perform private.erase_user(caller);

  return jsonb_build_object('household_deleted', preview ->> 'outcome' = 'delete_household');
end;
$$;

revoke all on function public.delete_account() from public;
grant execute on function public.delete_account() to authenticated;
