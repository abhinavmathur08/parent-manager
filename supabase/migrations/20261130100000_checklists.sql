-- K-02.1: started checklists (architecture section 3.6; spec FR3-CHK-3, FR3-CHK-4, R3-CHK-2,
-- NFR3-OFF-1, NFR3-SEC-1).
--
-- A checklist is a household's started copy of a starter template: one row naming the template,
-- the anchor its suggested due dates count from, and who started it (R3-CHK-2). Its items are
-- ordinary tasks with `source_kind = 'source.checklist'` and `source_id` = the checklist, so they
-- show in the Tasks tab like any other (FR3-CHK-6). Nothing else about the household's stage is
-- stored here: the template ID is the only hint, and it never goes to analytics (spec 3.3).
--
-- Synced (D-13), so a parent can start one offline (NFR3-OFF-1): the template ships in the app.
-- Parents only (spec section 2, T11): helpers never see a checklist row. The tasks it makes are
-- unshared and unassigned, so helpers don't see them either until a parent shares or assigns one.

create table public.checklists (
  id uuid primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  -- A starter template's ID (R3-CHK-1), such as checklist.newborn.first_weeks.
  template_id text not null check (template_id ~ '^checklist\.[a-z0-9_]+(\.[a-z0-9_]+)*$'),
  -- The day due offsets count from (FR3-CHK-4): the first of the due month when expecting, or
  -- the day it was started for a baby. A date in the household's timezone.
  anchor_date date not null,
  -- Set by the server, never the client.
  started_by uuid references auth.users (id) on delete set null,
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index checklists_household_idx on public.checklists (household_id, created_at);
create index checklists_started_by_idx on public.checklists (started_by);
-- A checklist's tasks, for S-48 and progress (FR3-CHK-6).
create index tasks_source_idx on public.tasks (source_id) where source_id is not null;

-- Refuse non-members first, so errors never leak another household, and stamp the starter.
create function private.check_checklist()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.is_erasing() then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.deleted_at is not null then
    return new;
  end if;
  if private.household_role(new.household_id) is null then
    raise exception 'not a member of this household' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.started_by := (select auth.uid());
  else
    new.started_by := old.started_by;
    if new.template_id <> old.template_id then
      raise exception 'a checklist keeps its template' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger check_checklist before insert or update on public.checklists
  for each row execute function private.check_checklist();

revoke all on function private.check_checklist() from public;

alter table public.checklists enable row level security;
revoke all on public.checklists from anon;

create policy "Parents read checklists"
  on public.checklists for select to authenticated
  using (private.household_role(household_id) = 'parent');
create policy "Parents start checklists"
  on public.checklists for insert to authenticated
  with check (private.household_role(household_id) = 'parent');
create policy "Parents change checklists"
  on public.checklists for update to authenticated
  using (private.household_role(household_id) = 'parent')
  with check (private.household_role(household_id) = 'parent');

-- Server timestamps and versions, tombstones, no hard deletes, the pull index and Realtime.
select private.enable_sync('public.checklists');

-- Deletion (A-04.3) and export (A-04.2), FR3-PRIV-1 and FR3-PRIV-2.
select private.register_for_deletion('public.checklists', 'household_id', 'household');
select private.register_for_deletion('public.checklists', 'started_by', 'user', 'set_null');
select private.register_for_export('public.checklists', 'household', 'household_id');
