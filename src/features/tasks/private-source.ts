import { useMemo } from 'react';

import { EVENTS, type EventRow } from '@/features/calendar/tables';
import type { Member } from '@/features/household/members';
import { useSyncedRows } from '@/lib/sync';

import { choreOf, type TaskDraft } from './editor';
import type { TaskRow } from './tables';

/**
 * A task's title can come from an event helpers can't see (FR3-LINK-2, R3-ACC-2). The parent
 * decides whether a helper sees it, so the app shows a one-line note wherever the task reaches
 * a helper: shared with helpers, assigned to one, or a chore one takes turns at (R3-ACC-1,
 * SR3-L1). Parents see every event, so the parent's own copy says which events are private.
 */

/** The IDs of the events on this device that aren't shared with helpers. */
export function usePrivateEventIds(): ReadonlySet<string> {
  const { rows } = useSyncedRows<EventRow>(EVENTS.name);
  return useMemo(
    () => new Set(rows.filter((row) => !row.deleted_at && !row.shared).map((row) => row.id)),
    [rows],
  );
}

/** Whether a saved task was made from an event that isn't shared with helpers. */
export function isPrivateSource(
  task: Pick<TaskRow, 'source_kind' | 'source_id'>,
  privateEventIds: ReadonlySet<string>,
): boolean {
  return (
    task.source_kind === 'source.event' && !!task.source_id && privateEventIds.has(task.source_id)
  );
}

/** Whether a member is a helper: a family member or caregiver (D-25). */
export function isHelper(
  members: readonly Pick<Member, 'userId' | 'role'>[],
  userId: string | null,
) {
  return !!userId && members.some((m) => m.userId === userId && m.role !== 'parent');
}

/**
 * Whether the editor shows the private-source note: the title came from a private event and the
 * draft puts the task in front of a helper.
 */
export function privateSourceNoteShown(
  draft: TaskDraft,
  members: readonly Pick<Member, 'userId' | 'role'>[],
): boolean {
  if (!draft.privateSource) return false;
  if (draft.shared) return true;
  const chore = choreOf(draft);
  if (chore.mode !== 'none' && chore.rotation.length > 0) {
    return chore.rotation.some((id) => isHelper(members, id));
  }
  return isHelper(members, draft.assigneeUserId);
}
