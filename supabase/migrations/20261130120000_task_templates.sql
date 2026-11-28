-- K-03: saved task templates (architecture section 3.6; spec FR3-CHK-7, FR3-PAY-2, R3-CHK-2,
-- NFR3-SEC-1; decision D-24).
--
-- A parent saves a checklist, or any selection of tasks, as a household template with its titles
-- and relative due offsets, and applies it later as a new checklist. Premium only, enforced here:
-- every policy needs private.household_is_premium, so a free household's insert is refused, and on
-- a lapse templates are hidden but kept, and the data export (a security definer function) still
-- includes them (FR-PAY-9). Parents only (spec section 2, T12).
--
-- Read and written online through PostgREST, like week templates (P-05): they're Premium and
-- small, and need a connection. Applying one writes an ordinary synced checklist and tasks, so
-- the result works offline.

create table public.task_templates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One task to make when the template is applied: free text the member wrote, or a starter item's
-- ID whose text comes from the locale files (R3-TASK-2), and days from the day it's applied.
create table public.task_template_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  template_id uuid not null references public.task_templates (id) on delete cascade,
  position integer not null check (position between 0 and 199),
  title text check (char_length(btrim(title)) between 1 and 200),
  template_item_id text check (template_item_id ~ '^checklist_item\.[a-z0-9_]+(\.[a-z0-9_]+)*$'),
  -- Null is Anytime.
  due_offset_days integer check (due_offset_days between 0 and 730),
  created_at timestamptz not null default now(),
  check (title is not null or template_item_id is not null),
  unique (template_id, position)
);

create index task_templates_household_idx on public.task_templates (household_id, created_at);
create index task_templates_created_by_idx on public.task_templates (created_by);
create index task_template_items_household_idx on public.task_template_items (household_id);

create trigger set_updated_at before update on public.task_templates
  for each row execute function private.set_updated_at();

-- The saver is always the caller.
create trigger stamp_template_creator before insert or update on public.task_templates
  for each row execute function private.stamp_template_creator();

-- An item belongs to a template of its own household, for life. Callers who may not write items
-- are refused first, the same way, so a wrong ID never tells them another household's template
-- exists.
create function private.check_task_template_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.is_erasing() then
    return new;
  end if;
  if private.household_role(new.household_id) is distinct from 'parent'
    or not private.household_is_premium(new.household_id) then
    raise exception 'not allowed to change this household''s templates' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.task_templates t
    where t.id = new.template_id and t.household_id = new.household_id
  ) then
    raise exception 'household_id does not match the template''s household' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger check_task_template_item before insert or update on public.task_template_items
  for each row execute function private.check_task_template_item();

-- PROPOSED: at most 50 saved task templates per household, as for week templates (D-9).
create function private.check_task_template_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('task_templates:' || new.household_id::text, 0));
  if (select count(*) from public.task_templates t where t.household_id = new.household_id)
    >= private.template_limit() then
    raise exception 'the household has the most templates allowed' using errcode = 'P0001',
      hint = 'template.limit';
  end if;
  return new;
end;
$$;

create trigger check_task_template_limit before insert on public.task_templates
  for each row execute function private.check_task_template_limit();

revoke all on function private.check_task_template_item() from public;
revoke all on function private.check_task_template_limit() from public;

alter table public.task_templates enable row level security;
alter table public.task_template_items enable row level security;
revoke all on public.task_templates, public.task_template_items from anon;
revoke truncate on public.task_templates, public.task_template_items from authenticated;

-- Premium parents only (T12, FR3-PAY-2).
create policy "Premium parents read task templates"
  on public.task_templates for select to authenticated
  using (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));
create policy "Premium parents save task templates"
  on public.task_templates for insert to authenticated
  with check (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));
create policy "Premium parents rename task templates"
  on public.task_templates for update to authenticated
  using (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id))
  with check (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));
create policy "Premium parents delete task templates"
  on public.task_templates for delete to authenticated
  using (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));

create policy "Premium parents read template items"
  on public.task_template_items for select to authenticated
  using (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));
create policy "Premium parents add template items"
  on public.task_template_items for insert to authenticated
  with check (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));
create policy "Premium parents delete template items"
  on public.task_template_items for delete to authenticated
  using (private.household_role(household_id) = 'parent' and private.household_is_premium(household_id));

-- ---------------------------------------------------------------------------
-- A checklist applied from a saved template names it instead of a starter template (R3-CHK-2).
-- A link, not a foreign key: deleting the template leaves the checklist and its tasks.
-- ---------------------------------------------------------------------------
alter table public.checklists alter column template_id drop not null;
alter table public.checklists add column saved_template_id uuid;
alter table public.checklists add constraint checklists_one_template
  check ((template_id is null) <> (saved_template_id is null));

create or replace function private.check_checklist()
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
    if new.template_id is distinct from old.template_id
      or new.saved_template_id is distinct from old.saved_template_id then
      raise exception 'a checklist keeps its template' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Deletion (A-04.3) and export (A-04.2): kept in export after a lapse (FR3-CHK-7, FR3-PRIV-1).
-- ---------------------------------------------------------------------------
select private.register_for_deletion('public.task_templates', 'household_id', 'household');
select private.register_for_deletion('public.task_templates', 'created_by', 'user', 'set_null');
select private.register_for_deletion('public.task_template_items', 'household_id', 'household');
select private.register_for_export('public.task_templates', 'household', 'household_id');
select private.register_for_export('public.task_template_items', 'household', 'household_id');
