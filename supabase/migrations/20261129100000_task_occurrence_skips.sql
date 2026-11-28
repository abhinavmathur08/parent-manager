-- T-03.2: who skipped a chore's occurrence and when (FR3-CHORE-3, architecture section 3.6).
--
-- Each occurrence is completed or skipped on its own, recording who and when. `done` is a check
-- column, so the sync layer already stamps done_by and done_at; this stamps skipped_by and
-- skipped_at the same way, on the server, so a device never chooses them. Unskipping clears
-- both. An after-done chore counts its next occurrence from skipped_at (FR3-CHORE-1).

alter table public.task_occurrences
  add column skipped_by uuid references auth.users (id) on delete set null,
  add column skipped_at timestamptz;

create index task_occurrences_skipped_by_idx on public.task_occurrences (skipped_by);

create function private.stamp_task_occurrence_skip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Account erasure clears user columns (section 3.4); the row is left as erasure sets it.
  if private.is_erasing() then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.deleted_at is not null then
    return new;
  end if;
  if not new.skipped then
    new.skipped_by := null;
    new.skipped_at := null;
  elsif tg_op = 'INSERT' or not old.skipped then
    new.skipped_by := (select auth.uid());
    new.skipped_at := now();
  else
    new.skipped_by := old.skipped_by;
    new.skipped_at := old.skipped_at;
  end if;
  return new;
end;
$$;

revoke all on function private.stamp_task_occurrence_skip() from public;

-- After the membership and role checks, before the sync triggers (triggers run by name).
create trigger stamp_task_occurrence_skip before insert or update on public.task_occurrences
  for each row execute function private.stamp_task_occurrence_skip();

-- Account deletion clears the member as "former member" (FR3-PRIV-2). Export already covers the
-- table.
select private.register_for_deletion('public.task_occurrences', 'skipped_by', 'user', 'set_null');
