# Phase 3 internal security review (L-09)

Issue #362, NFR3-SEC-1 and NFR3-SEC-2. Reviewed 2026-11-29 against `main` at `87ca678` (all Phase 3 items merged, including M-05 #404, #405, #409 and A-06 #406, #407, #408). The threat model is in [phase3-threat-model.md](phase3-threat-model.md). The Phase 2 review is [phase2-review.md](phase2-review.md).

## Result

**1 high, 1 medium and 3 low findings, each with a GitHub issue in the Phase 3 milestone. No critical.** The high finding (SR3-H1) needed the medium one (SR3-M1) to be reached. **Both are fixed** (SR3-H1 by #416, SR3-M1 by #417), so no high or critical finding is open. The three lows stay open.

| ID     | Severity | Finding                                                                       | Issue | Status      |
| ------ | -------- | ----------------------------------------------------------------------------- | ----- | ----------- |
| SR3-H1 | High     | Row triggers check a helper's role in the household the client sends          | #410  | Fixed, #416 |
| SR3-M1 | Medium   | A member can be active in two households at once (join race)                  | #411  | Fixed, #417 |
| SR3-L1 | Low      | No private-event note when a task from a private event goes to a helper       | #412  | Fixed, #420 |
| SR3-L2 | Low      | Assigned-to-you pushes aren't re-checked at send, and batch across households | #413  | Fixed, #419 |
| SR3-L3 | Low      | Checklist rows stay on a demoted parent's device                              | #414  | Fixed, #418 |

Severity, as in Phase 2: **critical** is a cross-household or unauthenticated breach; **high** is a member reading or changing what D-16 or D-25 forbids, or task text reaching a third party, without device access; **medium** needs a precondition the attacker must win or set up, a device, or a configuration step; **low** is defence in depth or a minor exposure to someone the parent chose.

## Scope and method

- **Database:** every Phase 3 migration (`20261128100000_tasks` to `20261201210000_member_task_release`): each table, policy, trigger and `SECURITY DEFINER` function, and the Phase 1 and 2 functions they rely on (`household_role`, `enable_sync`, `enable_scoped_sync`, `claim_pushes`, `enqueue_notification`, `delete_account`, the invitation and household RPCs). A catalog query on the local stack checked that every `public` and `private` function pins `search_path`, which functions `anon` and `authenticated` can execute, the trigger order on every Phase 3 table, and the scoped sync registry.
- **Tests:** ran every pgTAP file on the local stack at main's migrations, read the Phase 3 ones (`tasks_rls`, `tasks_helpers`, `task_done_history`, `task_occurrence_skips`, `task_sources`, `task_assigned`, `task_notification_prefs`, `checklists_rls`, `checklist_dismissals`, `task_templates`, `premium_lapse_phase3`, `member_task_release`, `phase3_export_deletion`) against NFR3-SEC-1, and added `phase3_security_review.test.sql`.
- **Edge Functions:** Phase 3 changed only `notify` (`copy.json`, `messages.ts`, tests). Read them and ran `pnpm run test:functions`.
- **App:** `src/features/tasks/` (sources, source chips, prefills, tasks from notes, editor, writes), `src/features/checklists/`, `src/features/notifications/task-reminders.ts` and its scheduler, the inbox's task entries, the analytics schema, crash reporting and every `console` call in Phase 3 code.
- **Dynamic checks** on the local stack only: the join race (SR3-M1) with two sessions, and the role-check bypass (SR3-H1) with direct SQL as `authenticated`; the experiment's rows were deleted afterwards. No hosted data was touched.
- Not done here: on-device checks (nothing in Phase 3 needs one beyond Phase 2's), the two-device harness (`pnpm run test:sync`), and the external review.

### Runs

- `pnpm run test:db` couldn't reach the shared local stack over the host port (Docker was overloaded, connections timed out), so each pgTAP file ran through `psql` inside the database container, after `pnpm supabase migration up` brought the stack to main. Every Phase 3 file passes. Six older files fail on that stack only because of rows other sessions left in it (whole-table counts in `households_rls`, `people_entitlements_rls`, `notifications`, `plan_week_reminder`, `task_assigned` test 6) or because `dblink` needs a password there (`ai_import_concurrency`); none touches Phase 3 rules. CI's fresh stack is the reference.
- `phase3_security_review.test.sql`: when first run, 10 passed and the 5 SR3-H1 cases were pgTAP `todo` and failed as expected. After #416 and #417 were merged, all 15 pass as plain tests (the fixture drops #417's unique index inside its transaction to build the two-household state).
- `pnpm run check`: lint, format, typecheck and the content checks pass. Jest ignores paths containing `/.claude/`, which this worktree's path has, so it was run separately with that pattern removed: 1,703 tests; the few that failed were 5-second timeouts under machine load (load average 14) and pass when re-run on their own. CI runs them normally.
- `pnpm run test:functions`: 150 passed. `pnpm audit`: no known vulnerabilities.

## OWASP MASVS L1 checklist

MASVS v2 controls that Phase 3 touches. "Partly" points to a finding.

| Control                                               | Result | Evidence                                                                                                                                                                                                |
| ----------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MASVS-STORAGE-1: sensitive data stored securely       | Pass   | Tasks, occurrences and checklists live in the SQLCipher synced copy like other modules; templates aren't stored on the device.                                                                          |
| MASVS-STORAGE-2: no sensitive data leaks from storage | Partly | Scoped sync drops tasks a member can no longer see. SR3-L3 (checklists after a demotion).                                                                                                               |
| MASVS-AUTH-1: secure authentication and authorization | Pass   | Every request carries the member's JWT; RLS and triggers decide (section "Database"). SR3-H1 and SR3-M1 were found here and are fixed (#416, #417).                                                     |
| MASVS-AUTH-3: sensitive operations need extra auth    | Pass   | Account deletion still needs a recent sign-in (`delete_account`, replaced in `20261201210000` with the check kept).                                                                                     |
| MASVS-PLATFORM-1: IPC used safely                     | Pass   | Push `data.task_id` and deep links open screens by ID; data still comes through RLS and the local copy.                                                                                                 |
| MASVS-PLATFORM-3: UI doesn't leak data                | Partly | Reminders show titles only with details on (`task-reminder-scheduler.tsx:63`); document sources never show a title. SR3-L1.                                                                             |
| MASVS-CODE-3: no known-vulnerable dependencies        | Pass   | `pnpm audit` clean; Phase 3 added no dependency.                                                                                                                                                        |
| MASVS-CODE-4: untrusted input validated               | Pass   | Check constraints on every text and ID column (lengths, ID patterns, repeat rule, offsets); triggers re-check membership, roles and households. SR3-H1 is about which household, not the input's shape. |
| MASVS-PRIVACY-1: minimal data                         | Pass   | No person tag, health field or birth date on tasks or checklists (R3-TASK-3, FR3-CHK-4); the anchor is the due month already stored (D-6).                                                              |
| MASVS-PRIVACY-2: no identifying data to third parties | Pass   | Analytics carry fixed values and counts (`schema.ts:154-189`); push copy is fixed and payloads hold IDs (`notify/messages.ts`); no Phase 3 code logs. SR3-L2 is an ID, not content.                     |
| MASVS-PRIVACY-4: user control over their data         | Pass   | Export and deletion cover every Phase 3 table and user column, including `rotation_user_ids` (`phase3_export_deletion`).                                                                                |

## Database, source links and notifications

What was checked and found sound, with evidence:

- **Every Phase 3 table** (`tasks`, `task_occurrences`, `checklists`, `checklist_dismissals`, `task_templates`, `task_template_items`) has `household_id`, RLS and `revoke all ... from anon`. Synced tables have select, insert and update policies only (hard deletes revoked by `enable_sync`); templates also have parent-only Premium delete policies. Each has a pgTAP test that another household can't read or write it. The template test's other household was Free, so `phase3_security_review` adds the Premium-to-Premium case (reads, rename, delete, add item).
- **R3-ACC-1 in SQL:** `task_visible` (`20261128110000_task_helpers.sql:25`) on select and update, within the done history (`20261128120000_task_done_history.sql:51-57`); occurrences follow their chore. `check_task` and `check_task_occurrence_role` hold T3 to T10, and `tasks_helpers` tests that a helper can't share, assign another helper, set a repeat or rotation, hand back a private task, or skip others' occurrences (NFR3-SEC-1). The one way round these was SR3-H1, now fixed.
- **Parent-only tables:** checklists, dismissals and templates refuse helpers by policy and trigger (`checklists_rls`, `checklist_dismissals`, `task_templates`).
- **`SECURITY DEFINER` functions:** all Phase 3 ones set `search_path = ''`; none in `public` except the replaced `delete_account` and `claim_pushes` (service role only). No `public` or `private` function lacks a pinned `search_path`. Private functions granted to `authenticated` (`can_read_task`, `can_edit_task`, `task_visible`, `task_history_start`, `task_done_visible`, `household_today`, `is_marking_chores`) are needed by policies and `WHEN` clauses, and `private` isn't exposed through PostgREST.
- **The lapse (M-05) is server-side and never deletes:** `mark_chores_for_tier` fires on the tier change from `apply_subscription_event`; `lapse_chores`, `resume_chores` and `fill_free_chores` (`20261201100000_chore_lapse.sql:265-328`) only update marks, under the chore advisory lock. `guard_chore_marks` (line 78) resets the marks on any client write, and marking mode needs a non-client `current_user` (line 49). On Free: the cap counts running chores only, rotation changes are refused, helper assignment is refused, templates and old done tasks are hidden by policy, and helpers lose every task (`household_role` is null). `premium_lapse_phase3` covers it end to end.
- **Source links (R3-ACC-2):** links aren't foreign keys and grant nothing; the chip reads the member's own synced copy, so a private event or a document they can't see shows only its kind (`sources.ts`, `use-task-source.ts`); the event title is shown only when the event row is there; documents never show a title, and a document task's prefill takes the ID and expiry only (`from-document.ts`, FR3-LINK-4). Prefilled event titles are the one copy, covered by SR3-L1.
- **Export and deletion (A-06):** every Phase 3 table is in both registries, with every user column (`assignee_user_id`, `done_by`, `created_by`, `updated_by`, `skipped_by`, `lapse_turn_user_id`, `started_by`, `dismissed_by`, template `created_by`); `drop_deleted_user_from_rotations` clears the `uuid[]` column. `release_member_tasks` (`20261201210000_member_task_release.sql:19`) runs on leaving, removal and account deletion; the parents' inbox entry carries a fixed event and a count; nothing is deleted.
- **Notifications and side channels (NFR3-SEC-2):** `task_assigned` copy is fixed in every locale with no placeholders; payloads hold task IDs; one ID reaches `data.task_id` only after a UUID check. Reminders and today's tasks are local, with titles only on opt-in and counts otherwise. Analytics properties are fixed values and counts; nothing carries a title, note, source title, template item ID, checklist name or stage. Sentry strips what text inputs could leak (no breadcrumbs from them, touch labels dropped, quoted text redacted), and no Phase 3 code calls `console`.

## Findings

### SR3-H1 (high): row triggers check a helper's role in the household the client sends, #410

**Fixed by #416:** a new `aa_keep_household` trigger fires first on every update of every table with a `household_id` and refuses a household change (42501) before any role check reads it (`20261202100000_keep_row_household.sql`, tested by `keep_row_household.test.sql`). The five cases in `phase3_security_review.test.sql` are now plain tests and pass.

The role checks in `check_task`, `check_task_occurrence`, `check_task_occurrence_role` (and Phase 2's `check_event`) call `private.household_role(new.household_id)`. Triggers run in name order, so they run before `sync_before_update`, which only then puts the row's own household back (`20261110100000_sync_rules.sql:70`). RLS evaluates `USING` and `WITH CHECK` on the real household, so the update is accepted. A caregiver or family member in household A who is also an active parent of household X adds `household_id = X` to an update and is treated as a parent: they can edit or delete a parent's tasks, share a private task assigned to them, change a chore's rule, skip or reassign others' occurrences, and edit a parent's shared events. Reads don't widen. `phase3_security_review.test.sql` proved each case (then marked `todo`) next to a passing control. Reaching it needed two active memberships, which SR3-M1 allowed, so it was rated high. **Fix:** in every trigger that reads the role from `new.household_id`, refuse a household change on update first (or read the role from `old.household_id`), across Phase 1 to 3 tables; then drop the `todo` line.

### SR3-M1 (medium): a member can be active in two households at once, #411

**Fixed by #417:** a partial unique index, `household_members_one_active`, allows one active membership per user, and the join RPCs take a per-user lock (`20261202110000_one_active_household.sql`, tested by `one_active_household.test.sql` and `one_active_household_race.test.sql`).

Phase 1 allows one household per account (spec section 2.1), but `household_members` has only its primary key, and `create_household` (`20261108100000_households.sql:215`) and `accept_invitation` (`20261111120000_invitation_rpcs.sql:278`) check for another active membership without a per-user lock. Two overlapping calls by the same user both pass. Shown on the local stack: two `create_household` calls left one user an active parent of two households. On its own it breaks the one-household assumption; with SR3-H1 it lets a helper act as a parent. **Fix:** a partial unique index on `household_members (user_id) where status = 'active' and deleted_at is null`, or a per-user advisory lock in the three RPCs, plus a pgTAP test.

### SR3-L1 (low): no private-event note when a task from a private event goes to a helper, #412

**Fixed by #420:** the editor notes a private-event title when the task is shared, assigned to a helper or a chore a helper takes turns at (`private-source.ts`); editing a saved task and the assign sheet work it out from the source event's `shared`, which covers tasks from notes; and S-50 notes a private event's lines. Tested by `private-source.test.tsx`, `task-editor.test.tsx` and `from-notes.test.tsx`.

The decided reading of FR3-LINK-2 keeps a private event's title in the task and shows a note when the parent turns on "share with helpers" (`task-editor-sheet.tsx:406`). Assigning the task to a helper shows it to them just the same, with no note, and tasks from preparation notes (S-50) carry no `privateSource` at all. Only the helper the parent chose sees it. **Fix:** show the note for a helper assignee too, in the editor and assign sheet, and pass `privateSource` from tasks from notes.

### SR3-L2 (low): assigned-to-you pushes aren't re-checked at send, #413

**Fixed by #419:** `claim_pushes` needs Premium for a helper and sends only the task IDs still the member's to do (`private.task_ids_still_assigned`), or nothing; `announce_task_assigned` joins only a waiting entry of the same household (`20261203110000_task_assigned_recheck.sql`, tested by `task_assigned_recheck.test.sql`).

`claim_pushes` checks only the member's switch for `task_assigned`, not that they can still see a task or, for a helper, that the household is still Premium. A push waits up to an hour (batching) or until quiet hours end, so a helper unassigned or lapsed meanwhile still gets the fixed copy and, for one task, its ID. Separately, `announce_task_assigned` batches into the newest waiting entry whatever its household, so a member who moves households within the hour can lose an assignment. **Fix:** re-check access and Premium for `task_assigned` in `claim_pushes`, keep only IDs still assigned to the user, and match the waiting entry's household.

### SR3-L3 (low): checklist rows stay on a demoted parent's device, #414

**Fixed by #418:** both tables are scoped (`20261203100000_checklists_scoped_sync.sql`, `scoped: true` in `src/features/checklists/tables.ts`), so a demoted parent's device drops them on its next visibility check, tested by `checklists_scoped_sync.test.sql` and the checklists harness.

`checklists` and `checklist_dismissals` are parent-only but not in scoped sync, and a role change doesn't clear the device. A parent changed to family member or caregiver keeps the starter template IDs and anchor dates, which hint at a pregnancy and the due month. They saw them as a parent. **Fix:** `enable_scoped_sync` for both tables, with a test.

### Noted, no action

- **Paused chores are paused on the device.** The server stops new chores past the free cap and new rotations on Free, and marks the rest paused, but a modified client could keep writing occurrences for a paused chore. That gives nothing a Free household can't already do with one-off tasks, and the spec puts expansion on the device (R3-CHORE-1).
- **A helper can take a shared task assigned to a parent.** `check_task` lets a helper set the assignee to themself on any task they can see. T6 allows taking; the parent sees who took it.
- **Helpers can link their tasks to any source ID**, though T17 makes documents a parent action in the app. Links grant nothing and show only their kind to members who can't see the source.
- **Inbox entries keep task IDs after the task is unassigned or deleted.** No text; the app resolves them from the member's own copy, as Phase 2's event entries.
- **`anon` can execute some `public` RPCs** (`delete_account`, invitation and household RPCs) through Supabase's default privileges; each refuses a null `auth.uid()`. Phase 1, unchanged by Phase 3.
- **The shared local stack** used by parallel sessions drifts from a fresh one (leftover rows, older migrations). CI is the reference for `test:db`; Jest's `/.claude/` ignore pattern means worktree sessions under `.claude/worktrees/` must override it to run unit tests locally.

## For the product owner

1. **SR3-H1 and SR3-M1** are fixed (#416, #417), so #362's "no open high or critical finding" holds. The three lows are fixed too (#412 by #420, #413 by #419, #414 by #418), so no finding from this review is open.
2. **The two-device harness** (`pnpm run test:sync`) proves NFR3-OFF-3 (a helper loses a task from their device on the next sync); it wasn't re-run here.
3. **External review (#265, D-20)** is still open. This document, the Phase 2 review and both threat models are its inputs.

## Re-running this review

Before the beta (#267): close or re-rate SR3-L1 to L3; re-run `pnpm audit`; and re-read any migration added after `20261202110000`.
