-- K-02.2: dismissed checklist suggestions (architecture section 3.6; spec FR3-CHK-2, NFR3-SEC-1).
--
-- The Tasks tab suggests the starter checklists for the household's stage until a parent starts
-- or dismisses each (FR3-CHK-2). A dismissal is one row per household and template, synced so it
-- stays hidden on both parents' devices. The device makes the ID with
-- stableId('checklist_dismissal', household_id, template_id), so two parents dismissing offline
-- write one row; the unique index holds even if one doesn't. Parents only, like checklists.
-- Undismissing isn't offered; a tombstone would bring the suggestion back.

create table public.checklist_dismissals (
  id uuid primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  template_id text not null check (template_id ~ '^checklist\.[a-z0-9_]+(\.[a-z0-9_]+)*$'),
  -- Set by the server, never the client.
  dismissed_by uuid references auth.users (id) on delete set null,
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create unique index checklist_dismissals_template_key
  on public.checklist_dismissals (household_id, template_id);
create index checklist_dismissals_dismissed_by_idx on public.checklist_dismissals (dismissed_by);

create function private.check_checklist_dismissal()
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
    new.dismissed_by := (select auth.uid());
  else
    new.dismissed_by := old.dismissed_by;
    if new.template_id <> old.template_id then
      raise exception 'a dismissal keeps its template' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger check_checklist_dismissal before insert or update on public.checklist_dismissals
  for each row execute function private.check_checklist_dismissal();

revoke all on function private.check_checklist_dismissal() from public;

alter table public.checklist_dismissals enable row level security;
revoke all on public.checklist_dismissals from anon;

create policy "Parents read dismissed suggestions"
  on public.checklist_dismissals for select to authenticated
  using (private.household_role(household_id) = 'parent');
create policy "Parents dismiss suggestions"
  on public.checklist_dismissals for insert to authenticated
  with check (private.household_role(household_id) = 'parent');
create policy "Parents change dismissed suggestions"
  on public.checklist_dismissals for update to authenticated
  using (private.household_role(household_id) = 'parent')
  with check (private.household_role(household_id) = 'parent');

select private.enable_sync('public.checklist_dismissals');

select private.register_for_deletion('public.checklist_dismissals', 'household_id', 'household');
select private.register_for_deletion('public.checklist_dismissals', 'dismissed_by', 'user', 'set_null');
select private.register_for_export('public.checklist_dismissals', 'household', 'household_id');
