-- SR3-L3 (#414): checklists and dismissed suggestions join scoped sync (C-01.3; spec R3-ACC-3,
-- NFR3-OFF-3, section 2 T11).
--
-- Both tables are parent-only, but a role change (`change_member_role`) leaves the member's
-- device as it was, so a parent made a family member or caregiver kept every checklist row:
-- starter template IDs and anchor dates, which hint at the household's stage and due month
-- (AS3-3). RLS already stops new rows reaching them. Scoped, the device asks `visible_ids` which
-- rows it may still see and drops the rest within a minute online, or right after reconnecting.
-- The devices' definitions in src/features/checklists/tables.ts set `scoped: true` to match.

select private.enable_scoped_sync('public.checklists');
select private.enable_scoped_sync('public.checklist_dismissals');
