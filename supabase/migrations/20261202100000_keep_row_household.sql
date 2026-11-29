-- SR3-H1 (#410), NFR3-SEC-1, R3-ACC-1, D-25, D-16: a row's household is the one it is stored in,
-- whatever the client sends.
--
-- Row triggers check the caller's role with private.household_role(new.household_id). Triggers
-- fire in name order, and sync_before_update (which puts the stored household back) sorts after
-- the check_* triggers, so an update that also sent another household's ID was checked against
-- that household. A helper who was a parent elsewhere passed every parent-only rule.
--
-- aa_keep_household runs first on every update of every public table with a household_id column,
-- synced or not, and refuses any change to household_id (42501) before another trigger reads it.
-- Every later trigger, and RLS's WITH CHECK, then sees only the row's stored household. No
-- client or server path moves a row between households: synced tables put it back silently
-- until now, and people, pantry items, ingredients and busy blocks already refused it per table
-- (23514). Refusing it everywhere, first, replaces both with one rule.
--
-- A table created later gets the trigger from private.enable_sync, or must call
-- private.keep_household_on itself; keep_row_household.test.sql fails for any table without it.

create function private.keep_household()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.household_id is distinct from old.household_id then
    raise exception 'a row cannot move to another household' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.keep_household() from public;

-- "aa_" sorts before every other trigger name, so it fires first (Postgres fires same-event
-- triggers in name order).
create function private.keep_household_on(target regclass)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from pg_catalog.pg_attribute
    where attrelid = target and attname = 'household_id' and attnum > 0 and not attisdropped
  ) then
    raise exception 'keep_household_on: % has no household_id column', target;
  end if;
  execute format(
    'create trigger aa_keep_household before update on %s for each row execute function private.keep_household()',
    target);
end;
$$;

revoke all on function private.keep_household_on(regclass) from public;

do $$
declare
  rel regclass;
begin
  for rel in
    select c.oid::regclass
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and a.attname = 'household_id' and a.attnum > 0 and not a.attisdropped
    order by c.relname
  loop
    perform private.keep_household_on(rel);
  end loop;
end;
$$;

-- New synced tables get the rule with the rest of the sync rules. Unchanged from
-- 20261110100000_sync_rules.sql apart from the keep_household_on call.
create or replace function private.enable_sync(target regclass, check_columns text[] default '{}')
returns void
language plpgsql
set search_path = ''
as $$
declare
  col text;
  expected text;
  actual text;
  args text;
  table_name text;
begin
  for col, expected in
    select c, t from unnest(
      array['id', 'household_id', 'version', 'created_at', 'updated_at', 'deleted_at'],
      array['uuid', 'uuid', 'integer', 'timestamp with time zone', 'timestamp with time zone',
            'timestamp with time zone']) as s(c, t)
    union all
    select c || suffix, t
    from unnest(check_columns) c,
      (values ('', 'boolean'), ('_at', 'timestamp with time zone'), ('_by', 'uuid')) v(suffix, t)
  loop
    select format_type(atttypid, atttypmod) into actual
    from pg_catalog.pg_attribute
    where attrelid = target and attname = col and attnum > 0 and not attisdropped;
    if actual is distinct from expected then
      raise exception 'enable_sync: % needs column % of type %', target, col, expected;
    end if;
  end loop;

  if not (select relrowsecurity from pg_catalog.pg_class where oid = target) then
    raise exception 'enable_sync: % must have row-level security enabled', target;
  end if;

  select relname into table_name from pg_catalog.pg_class where oid = target;
  select coalesce(string_agg(quote_literal(c), ', '), '') into args from unnest(check_columns) c;

  -- SR3-H1: before any role check sees the client's household_id.
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = target and tgname = 'aa_keep_household' and not tgisinternal
  ) then
    perform private.keep_household_on(target);
  end if;
  execute format(
    'create trigger sync_before_insert before insert on %s for each row execute function private.sync_before_insert(%s)',
    target, args);
  execute format(
    'create trigger sync_before_update before update on %s for each row execute function private.sync_before_update(%s)',
    target, args);
  -- Deletes are soft: clients set deleted_at instead.
  execute format('revoke delete, truncate on %s from anon, authenticated', target);
  -- Pulls read a household's rows in updated_at, id order.
  execute format('create index %I on %s (household_id, updated_at, id)', table_name || '_sync_idx', target);
  -- Realtime (H-06.4) sends the table's changes to members; it applies RLS per subscriber.
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    execute format('alter publication supabase_realtime add table %s', target);
  end if;
end;
$$;

revoke all on function private.enable_sync(regclass, text[]) from public;
