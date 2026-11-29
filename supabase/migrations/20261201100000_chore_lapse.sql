-- M-05: what a lapse to Free does to chores, and what Premium coming back restores (spec
-- FR3-CHORE-6, FR3-CHORE-7, FR3-PAY-2, R3-PAY-1; architecture section 8; decision D-24).
--
-- The server decides, the device follows. When the household's tier changes, the server marks
-- its chores; devices read the marks from the synced task rows and expand occurrences to match
-- (src/features/tasks/chores.ts). Clients can't set or clear the marks.
--
-- On a lapse (Premium to Free):
--   - Every live chore gets `lapsed_at`. Its rotation stops: the device keeps each occurrence with
--     the member whose turn it was at that moment.
--   - The household's earliest-created live chores, up to the free cap (`tasks.limits`
--     `free_chores`), keep running. The rest get `paused`: the occurrence open at `lapsed_at`
--     stays as an ordinary task, and no later occurrence appears.
--   - Nothing is deleted: rules, rotations, occurrences and saved templates stay, and export
--     includes them.
-- While on Free, a running chore that's deleted or stops repeating lets the earliest paused one
-- run again, from that day.
-- When Premium comes back, every mark is cleared and paused chores resume from that day
-- (`resume_on`), with rotation.
--
-- Paused chores don't count toward the free cap (FR3-CHORE-7).

alter table public.tasks
  -- When a lapse stopped this chore's rotation (and paused it, if `paused`). Null on Premium.
  add column lapsed_at timestamptz,
  -- Past the free cap at the lapse: no new occurrences until Premium or a free place returns.
  add column paused boolean not null default false,
  -- The first day the chore may have an occurrence again after a pause, in the household's
  -- timezone. Occurrences missed while paused never come back as overdue.
  add column resume_on date,
  add constraint tasks_paused_lapsed_check check (not paused or lapsed_at is not null);

-- ---------------------------------------------------------------------------
-- The server's own writes. Set only inside the functions below, which run as their owner, so a
-- client can't turn it on (as private.is_erasing).
-- ---------------------------------------------------------------------------
create function private.is_marking_chores()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('private.marking_chores', true), '') = 'on'
    and current_user not in ('anon', 'authenticated')
$$;

revoke all on function private.is_marking_chores() from public;
grant execute on function private.is_marking_chores() to authenticated;

-- The server's marks skip the membership and role checks: a lapse arrives from the billing
-- webhook, with no member signed in. Sync still versions the rows, so devices pull them.
drop trigger check_task on public.tasks;
create trigger check_task before insert or update on public.tasks
  for each row when (not private.is_marking_chores())
  execute function private.check_task();

drop trigger limit_task_chores on public.tasks;
create trigger limit_task_chores before insert or update on public.tasks
  for each row when (not private.is_marking_chores())
  execute function private.limit_task_chores();

-- ---------------------------------------------------------------------------
-- Clients never set the marks. A task that stops repeating is no longer paused.
-- Named to run after check_task and before limit_task_chores and the sync triggers.
-- ---------------------------------------------------------------------------
create function private.guard_chore_marks()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if private.is_marking_chores() or private.is_erasing() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.lapsed_at := null;
    new.paused := false;
    new.resume_on := null;
    return new;
  end if;
  if old.deleted_at is not null then
    return new;
  end if;
  new.lapsed_at := old.lapsed_at;
  new.paused := old.paused;
  new.resume_on := old.resume_on;
  if new.repeat is null and new.after_done_days is null then
    new.lapsed_at := null;
    new.paused := false;
  end if;
  return new;
end;
$$;

revoke all on function private.guard_chore_marks() from public;

create trigger guard_chore_marks before insert or update on public.tasks
  for each row execute function private.guard_chore_marks();

-- ---------------------------------------------------------------------------
-- The free cap counts running chores only (FR3-CHORE-7). Otherwise as T-01.1.
-- ---------------------------------------------------------------------------
create or replace function private.limit_task_chores()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  is_chore constant boolean := new.repeat is not null or new.after_done_days is not null;
begin
  if private.is_erasing() or new.deleted_at is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.deleted_at is not null then
    return new;
  end if;
  if private.household_is_premium(new.household_id) then
    return new;
  end if;

  if new.rotation_user_ids is not null
    and (tg_op = 'INSERT' or new.rotation_user_ids is distinct from old.rotation_user_ids) then
    -- A constraint error, so the device's queue refuses the write at once (architecture section
    -- 5) and the app shows the Premium sheet (trigger `chore_rotation`, FR3-PAY-1).
    raise exception 'rotation needs Premium' using errcode = '23514',
      hint = 'tasks.rotation_premium';
  end if;

  if is_chore and (tg_op = 'INSERT' or (old.repeat is null and old.after_done_days is null)) then
    -- One household at a time, so two concurrent writes can't both take the last place.
    perform pg_advisory_xact_lock(hashtextextended('task_chores:' || new.household_id::text, 0));
    if (select count(*) from public.tasks t
        where t.household_id = new.household_id and t.id <> new.id and t.deleted_at is null
          and not t.paused
          and (t.repeat is not null or t.after_done_days is not null))
      >= private.free_chore_cap() then
      -- The Premium sheet's trigger `recurring_chore` (FR3-PAY-1).
      raise exception 'the household has the most recurring chores allowed on Free'
        using errcode = '23514', hint = 'tasks.chore_limit';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Marking
-- ---------------------------------------------------------------------------
-- Today in the household's timezone.
create function private.household_today(target uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone coalesce(h.timezone, 'UTC'))::date
  from public.households h where h.id = target
$$;

revoke all on function private.household_today(uuid) from public;
grant execute on function private.household_today(uuid) to authenticated;

-- On Free, lets the earliest paused chores run again while there's room under the cap.
create function private.fill_free_chores(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  room integer;
begin
  if private.household_is_premium(target) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('task_chores:' || target::text, 0));
  room := private.free_chore_cap() - (
    select count(*) from public.tasks t
    where t.household_id = target and t.deleted_at is null and not t.paused
      and (t.repeat is not null or t.after_done_days is not null));
  if room <= 0 then
    return;
  end if;
  perform set_config('private.marking_chores', 'on', true);
  update public.tasks t set paused = false, resume_on = private.household_today(target)
  where t.id in (
    select p.id from public.tasks p
    where p.household_id = target and p.deleted_at is null and p.paused
    order by p.created_at, p.id
    limit room
  );
  perform set_config('private.marking_chores', 'off', true);
end;
$$;

-- A lapse: stop every rotation, and pause chores past the cap (FR3-CHORE-6).
create function private.lapse_chores(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('task_chores:' || target::text, 0));
  perform set_config('private.marking_chores', 'on', true);
  update public.tasks t set lapsed_at = now(), paused = ranked.n > private.free_chore_cap()
  from (
    select c.id, row_number() over (order by c.created_at, c.id) as n
    from public.tasks c
    where c.household_id = target and c.deleted_at is null
      and (c.repeat is not null or c.after_done_days is not null)
  ) ranked
  where t.id = ranked.id;
  perform set_config('private.marking_chores', 'off', true);
end;
$$;

-- Premium is back: rotations restart, and paused chores resume from today.
create function private.resume_chores(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('private.marking_chores', 'on', true);
  update public.tasks t
  set resume_on = case when t.paused then private.household_today(target) else t.resume_on end,
    paused = false, lapsed_at = null
  where t.household_id = target and t.deleted_at is null and t.lapsed_at is not null;
  perform set_config('private.marking_chores', 'off', true);
end;
$$;

revoke all on function private.fill_free_chores(uuid) from public;
revoke all on function private.lapse_chores(uuid) from public;
revoke all on function private.resume_chores(uuid) from public;

-- The tier changes only through public.apply_subscription_event (M-01.2).
create function private.mark_chores_for_tier()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.tier = 'premium' then
    perform private.resume_chores(new.household_id);
  else
    perform private.lapse_chores(new.household_id);
  end if;
  return null;
end;
$$;

revoke all on function private.mark_chores_for_tier() from public;

create trigger mark_chores_for_tier after update of tier on public.household_entitlements
  for each row when (old.tier is distinct from new.tier)
  execute function private.mark_chores_for_tier();

-- A running chore deleted, or no longer repeating, on Free frees a place.
create function private.fill_free_chores_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.fill_free_chores(new.household_id);
  return null;
end;
$$;

revoke all on function private.fill_free_chores_after_change() from public;

create trigger fill_free_chores after update on public.tasks
  for each row when (
    old.deleted_at is null and not old.paused
    and (old.repeat is not null or old.after_done_days is not null)
    and (new.deleted_at is not null or (new.repeat is null and new.after_done_days is null))
  )
  execute function private.fill_free_chores_after_change();
