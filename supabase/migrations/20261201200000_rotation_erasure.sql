-- A-06 (FR3-PRIV-2): account deletion leaves no trace of the member in chore rotations.
--
-- The deletion registry clears single user columns, and its coverage test finds them by name.
-- `tasks.rotation_user_ids` is an array of user IDs, so the registry can't clear it: this
-- trigger does, whenever an auth user is deleted, deleted tasks included.
--
-- Additive: no existing function is replaced.

-- Whenever an auth user goes (erase_user, or an operator deleting one), no rotation keeps their
-- ID. A rotation of three or more carries on without them; one left with a single member becomes
-- that member's chore, since a rotation needs two (R3-CHORE-3). It runs as a system write (the
-- erasure mode), so the task triggers' checks skip and versions bump for devices to pull.
create function private.drop_deleted_user_from_rotations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  nested constant boolean := private.is_erasing();
  saved text[];
begin
  if not nested then
    saved := private.begin_erasure();
  end if;
  update public.tasks t set
    rotation_user_ids = case
      when cardinality(array_remove(t.rotation_user_ids, old.id)) >= 2
        then array_remove(t.rotation_user_ids, old.id)
    end,
    assignee_user_id = case
      when cardinality(array_remove(t.rotation_user_ids, old.id)) >= 2
        then nullif(t.assignee_user_id, old.id)
      else (array_remove(t.rotation_user_ids, old.id))[1]
    end
  where old.id = any (t.rotation_user_ids);
  if not nested then
    perform private.end_erasure(saved);
  end if;
  return old;
end;
$$;

revoke all on function private.drop_deleted_user_from_rotations() from public;

create trigger drop_deleted_user_from_rotations
  before delete on auth.users
  for each row execute function private.drop_deleted_user_from_rotations();
