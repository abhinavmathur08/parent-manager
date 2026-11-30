-- SR3-L2 (#413): "assigned to you" pushes are checked again when they're sent, and batch per
-- household (FR3-NOT-3, R3-ACC-3, NFR3-SEC-2).
--
-- A push can wait up to an hour (batching) or until quiet hours end. Until now `claim_pushes`
-- checked only the member's switch, so a helper unassigned meanwhile, or in a household that
-- lapsed to Free, still got "New tasks for you" and, for one task, its ID. Now, at send time:
-- - the member is still an active member (as before), and a helper's household is still Premium
--   (helpers stay `active` on a lapse; `household_role()` is what goes null for them);
-- - the payload keeps only the IDs of tasks still theirs to do: the task, or an open occurrence of
--   it, is assigned to them, in that household, open and not deleted, so they can still see it
--   (R3-ACC-1). With none left, nothing is sent. The payload stays task IDs only.
-- And `announce_task_assigned` joins only a waiting entry of the same household, so a member who
-- moves households within the hour no longer has a new task's ID added to the old household's
-- entry, which the membership check would then drop unsent.

-- The task IDs in `ids` (a JSON array) that are still `member`'s to do in `household`, in order.
create function private.task_ids_still_assigned(member uuid, household uuid, ids jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(x.id) order by x.ord), '[]'::jsonb)
  from jsonb_array_elements_text(
    case when jsonb_typeof(ids) = 'array' then ids else '[]'::jsonb end
  ) with ordinality as x (id, ord)
  where x.id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and exists (
      select 1 from public.tasks t
      where t.id = x.id::uuid and t.household_id = household
        and t.deleted_at is null and not t.done
        and (
          t.assignee_user_id = member
          or exists (
            select 1 from public.task_occurrences o
            where o.task_id = t.id and o.household_id = household
              and o.assignee_user_id = member
              and o.deleted_at is null and not o.done and not o.skipped
          )
        )
    )
$$;

revoke all on function private.task_ids_still_assigned(uuid, uuid, jsonb) from public;

-- As in 20261129210000, matching the waiting entry's household too.
create or replace function private.announce_task_assigned(recipient uuid, target_household uuid, task uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  waiting public.notifications;
  last_push timestamptz;
  created uuid;
begin
  select * into waiting from public.notifications n
  where n.user_id = recipient and n.type = 'task_assigned' and n.pushed_at is null
    and n.deliver_at is not null and n.household_id = target_household
  order by n.created_at desc
  limit 1
  for update;

  if found then
    if not ((waiting.payload -> 'task_ids') ? task::text)
      and jsonb_array_length(waiting.payload -> 'task_ids') < private.task_assigned_batch() then
      update public.notifications
      set payload = jsonb_build_object('task_ids', (waiting.payload -> 'task_ids') || to_jsonb(task::text)),
        read_at = null
      where id = waiting.id;
    end if;
    return;
  end if;

  created := private.enqueue_notification(recipient, target_household, 'task_assigned',
    jsonb_build_object('task_ids', jsonb_build_array(task)));
  if created is null then
    return;
  end if;

  select max(n.pushed_at) into last_push from public.notifications n
  where n.user_id = recipient and n.type = 'task_assigned' and n.pushed_at is not null;
  if last_push > now() - private.task_assigned_interval() then
    update public.notifications
    set deliver_at = greatest(deliver_at, last_push + private.task_assigned_interval())
    where id = created;
  end if;
end;
$$;

-- As in 20261129210000, re-checking `task_assigned` at send time.
create or replace function public.claim_pushes(batch integer default 100)
returns table (
  id uuid,
  user_id uuid,
  type text,
  payload jsonb,
  locale text,
  tokens text[]
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select n.id from public.notifications n
    where n.pushed_at is null and n.deliver_at is not null and n.deliver_at <= now()
      and n.push_attempts < 5
    order by n.deliver_at
    limit batch
    for update skip locked
  ),
  claimed as (
    update public.notifications n
    set pushed_at = now(), push_attempts = n.push_attempts + 1
    from due
    where n.id = due.id
    returning n.id, n.user_id, n.household_id, n.type, n.payload
  )
  select c.id, c.user_id, c.type,
    -- An "assigned to you" push names only the tasks still the member's (SR3-L2).
    case when c.type = 'task_assigned' then jsonb_build_object('task_ids', k.ids) else c.payload end,
    coalesce(p.locale, h.locale) as locale,
    array(select t.token from public.push_tokens t where t.user_id = c.user_id order by t.token) as tokens
  from claimed c
  join public.households h on h.id = c.household_id and h.deleted_at is null
  join public.household_members m
    on m.household_id = c.household_id and m.user_id = c.user_id
    and m.status = 'active' and m.deleted_at is null
  left join public.profiles p on p.id = c.user_id
  left join lateral (
    select private.task_ids_still_assigned(c.user_id, c.household_id, c.payload -> 'task_ids') as ids
    where c.type = 'task_assigned'
  ) k on true
  where c.type = 'test'
    or (c.type = 'plan_week' and (private.notification_prefs_of(c.user_id)).plan_week)
    or (c.type = 'list_ready' and (private.notification_prefs_of(c.user_id)).list_ready)
    or (c.type = 'event_changed' and (private.notification_prefs_of(c.user_id)).event_changes
      and private.household_is_premium(c.household_id)
      and private.member_can_see_event(c.user_id, (c.payload ->> 'event_id')::uuid))
    or (c.type = 'who_taking' and (private.notification_prefs_of(c.user_id)).who_taking
      and m.role = 'parent'
      and private.occurrence_untaken((c.payload ->> 'event_id')::uuid, (c.payload ->> 'date')::date))
    or (c.type = 'document_expiring' and (private.notification_prefs_of(c.user_id)).document_expiry
      and m.role = 'parent' and private.household_is_premium(c.household_id))
    or (c.type = 'task_assigned' and (private.notification_prefs_of(c.user_id)).task_assigned
      and (m.role = 'parent' or private.household_is_premium(c.household_id))
      and jsonb_array_length(k.ids) > 0);
end;
$$;

revoke all on function public.claim_pushes(integer) from public, anon, authenticated;
grant execute on function public.claim_pushes(integer) to service_role;
