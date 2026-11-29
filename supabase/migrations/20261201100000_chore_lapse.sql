-- M-05: what a lapse to Free does to chores, and what Premium coming back restores (spec
-- FR3-CHORE-6, FR3-CHORE-7, FR3-PAY-2, R3-PAY-1; architecture section 8; decision D-24).
--
-- The server decides, the device follows. When the household's tier changes, the server marks
-- its chores; devices read the marks from the synced task rows and expand occurrences to match
-- (src/features/tasks/chores.ts). Clients can't set or clear the marks.
--
-- On a lapse (Premium to Free):
--   - Every live chore gets `lapsed_at`. Its rotation stops on `lapse_turn_user_id`, the member
--     whose turn it was then, worked out here as the device does (R3-CHORE-3). A family member or
--     caregiver loses access on Free, so their turn goes to the first parent in the rotation
--     (decided 2026-11-29).
--   - The household's earliest-created live chores, up to the free cap (`tasks.limits`
--     `free_chores`), keep running. The rest get `paused` and `paused_at`: the occurrence open at
--     `paused_at` stays as an ordinary task, and no later occurrence appears.
--   - Nothing is deleted: rules, rotations, occurrences and saved templates stay, and export
--     includes them.
-- While on Free, a running chore that's deleted or stops repeating lets the earliest paused one
-- run again, from that day.
-- When Premium comes back, the marks are cleared and paused chores resume from that day
-- (`resume_on`), with rotation. `paused_at` stays, so the device keeps the occurrence held open
-- while paused if it's still undone; the ones missed while paused don't come back (decided
-- 2026-11-29).
--
-- Paused chores don't count toward the free cap (FR3-CHORE-7).

alter table public.tasks
  -- When a lapse stopped this chore's rotation (and paused it, if `paused`). Null on Premium.
  add column lapsed_at timestamptz,
  -- Where a lapse stopped the rotation: the member whose turn it was, or the first parent in the
  -- rotation for a helper's turn. Null when no rotation is stopped.
  add column lapse_turn_user_id uuid references auth.users (id) on delete set null,
  -- Past the free cap at the lapse: no new occurrences until Premium or a free place returns.
  add column paused boolean not null default false,
  -- When the chore was last paused. Kept after it resumes, to find the occurrence held open.
  add column paused_at timestamptz,
  -- The first day the chore may have an occurrence again after a pause, in the household's
  -- timezone. Occurrences missed while paused never come back as overdue.
  add column resume_on date,
  add constraint tasks_paused_lapsed_check
    check (not paused or (lapsed_at is not null and paused_at is not null));

create index tasks_lapse_turn_user_id_idx on public.tasks (lapse_turn_user_id);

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
    new.lapse_turn_user_id := null;
    new.paused := false;
    new.paused_at := null;
    new.resume_on := null;
    return new;
  end if;
  if old.deleted_at is not null then
    return new;
  end if;
  new.lapsed_at := old.lapsed_at;
  new.lapse_turn_user_id := old.lapse_turn_user_id;
  new.paused := old.paused;
  new.paused_at := old.paused_at;
  new.resume_on := old.resume_on;
  if new.repeat is null and new.after_done_days is null then
    new.lapsed_at := null;
    new.lapse_turn_user_id := null;
    new.paused := false;
    new.paused_at := null;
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

-- Whose turn a rotating chore is now, as the device works it out (src/features/tasks/chores.ts
-- nextAssignee, R3-CHORE-3): the member after whoever did the last done occurrence (or whom it was
-- for), else the chore's assignee if they're in the rotation, else the first. A family member's or
-- caregiver's turn goes to the first parent in the rotation, since they lose access on Free
-- (decided 2026-11-29); null, for anyone, if the rotation has no parent.
create function private.lapse_turn(target public.tasks)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  rotation constant uuid[] := target.rotation_user_ids;
  last record;
  turn uuid;
  idx integer;
begin
  if rotation is null or cardinality(rotation) < 2 then
    return null;
  end if;
  select o.done_by, o.assignee_user_id into last
  from public.task_occurrences o
  where o.task_id = target.id and o.deleted_at is null and o.done
  order by o.original_date desc, o.done_at desc nulls last
  limit 1;
  if not found then
    turn := rotation[coalesce(array_position(rotation, target.assignee_user_id), 1)];
  else
    idx := coalesce(array_position(rotation, last.done_by),
      array_position(rotation, last.assignee_user_id));
    turn := case when idx is null then rotation[1]
      else rotation[idx % cardinality(rotation) + 1] end;
  end if;
  if private.is_active_parent(target.household_id, turn) then
    return turn;
  end if;
  select r.member into turn
  from unnest(rotation) with ordinality as r(member, n)
  where private.is_active_parent(target.household_id, r.member)
  order by r.n
  limit 1;
  return turn;
end;
$$;

revoke all on function private.lapse_turn(public.tasks) from public;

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
  update public.tasks t set lapsed_at = now(), lapse_turn_user_id = private.lapse_turn(t),
    paused = ranked.n > private.free_chore_cap(),
    paused_at = case when ranked.n > private.free_chore_cap() then now() else t.paused_at end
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
    paused = false, lapsed_at = null, lapse_turn_user_id = null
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

-- Account deletion clears the member as "former member" (FR3-PRIV-2). Export covers the table.
select private.register_for_deletion('public.tasks', 'lapse_turn_user_id', 'user', 'set_null');
