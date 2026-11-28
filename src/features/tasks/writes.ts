import { useCallback } from 'react';

import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import type { ChoreOccurrence } from './chores';
import type { AssigneeRole } from './editor';
import { isChore, TASK_OCCURRENCES, TASKS, type TaskRow } from './tables';

/** `task_*` events' `source`: `manual`, or the source kind's fixed half (`source.event` is `event`). */
export function sourceCode(task: Pick<TaskRow, 'source_kind'>) {
  return (task.source_kind?.slice('source.'.length) ?? 'manual') as
    'manual' | 'plan_entry' | 'grocery_item' | 'event' | 'document' | 'checklist';
}

/**
 * Completing, reopening, assigning and deleting a task through the sync layer, so each works
 * offline and reaches the partner within 2 seconds online (FR3-TASK-6). `done` is the check
 * column, so the server records who completed it and when, and a stale reopen can't undo it
 * (R3-TASK-1, NFR3-OFF-2). Analytics carry fixed values and booleans only.
 */
export function useTaskWrites(userId: string | null) {
  const writer = useSyncWriter();

  const complete = useCallback(
    async (task: TaskRow, wasOverdue: boolean) => {
      await writer.update(TASKS.name, task.id, { done: true });
      track('task_completed', {
        source: sourceCode(task),
        was_overdue: wasOverdue,
        by_assignee: task.assignee_user_id !== null && task.assignee_user_id === userId,
        recurring: isChore(task),
      });
    },
    [writer, userId],
  );

  const reopen = useCallback(
    async (task: TaskRow) => {
      await writer.update(TASKS.name, task.id, { done: false });
      track('task_reopened', { recurring: isChore(task) });
    },
    [writer],
  );

  const assign = useCallback(
    async (
      task: TaskRow,
      assigneeUserId: string | null,
      role: AssigneeRole,
      via: 'chip' | 'detail' | 'take',
    ) => {
      await writer.update(TASKS.name, task.id, { assignee_user_id: assigneeUserId });
      track('task_assigned', { assignee_role: role, via });
    },
    [writer],
  );

  /** The final tombstone, written once the undo bar goes (NFR-REL-5). */
  const remove = useCallback(
    async (task: TaskRow) => {
      await writer.remove(TASKS.name, task.id);
      track('task_deleted', { recurring: isChore(task), scope: 'all' });
    },
    [writer],
  );

  /**
   * One occurrence of a chore (FR3-CHORE-3, FR3-CHORE-4). Its row is written the first time it's
   * touched, under the ID every device gives it, with the assignee it had then, so a rotation's
   * turn is kept (R3-CHORE-2, R3-CHORE-3). Clients never delete one: undoing sets it back.
   */
  const touch = useCallback(
    async (occurrence: ChoreOccurrence, values: Record<string, boolean | string | null>) => {
      if (occurrence.row) {
        await writer.update(TASK_OCCURRENCES.name, occurrence.id, values);
        return;
      }
      await writer.insert(TASK_OCCURRENCES.name, occurrence.id, {
        task_id: occurrence.taskId,
        original_date: occurrence.originalDate,
        assignee_user_id: occurrence.assigneeUserId,
        skipped: false,
        done: false,
        ...values,
      });
    },
    [writer],
  );

  const completeOccurrence = useCallback(
    async (task: TaskRow, occurrence: ChoreOccurrence, wasOverdue: boolean) => {
      await touch(occurrence, { done: true, skipped: false });
      track('task_completed', {
        source: sourceCode(task),
        was_overdue: wasOverdue,
        by_assignee: occurrence.assigneeUserId !== null && occurrence.assigneeUserId === userId,
        recurring: true,
      });
    },
    [touch, userId],
  );

  /** Undoes a completion or a skip; the row exists by then. */
  const reopenOccurrence = useCallback(
    async (occurrenceId: string, wasSkip = false) => {
      await writer.update(
        TASK_OCCURRENCES.name,
        occurrenceId,
        wasSkip ? { skipped: false } : { done: false },
      );
      if (!wasSkip) track('task_reopened', { recurring: true });
    },
    [writer],
  );

  /**
   * Skips one occurrence (FR3-CHORE-3): the next one comes up. Asked for as "this occurrence"
   * of a delete, it's also a `task_deleted` with `scope` `one` (FR3-TASK-8).
   */
  const skipOccurrence = useCallback(
    async (occurrence: ChoreOccurrence, viaDelete = false) => {
      await touch(occurrence, { skipped: true });
      track('chore_occurrence_skipped', {});
      if (viaDelete) track('task_deleted', { recurring: true, scope: 'one' });
    },
    [touch],
  );

  /** Reassigning one occurrence changes only that one (FR3-CHORE-4). */
  const assignOccurrence = useCallback(
    async (
      occurrence: ChoreOccurrence,
      assigneeUserId: string | null,
      role: AssigneeRole,
      via: 'chip' | 'detail' | 'take',
    ) => {
      await touch(occurrence, { assignee_user_id: assigneeUserId });
      track('task_assigned', { assignee_role: role, via });
      track('chore_occurrence_reassigned', {});
    },
    [touch],
  );

  return {
    complete,
    reopen,
    assign,
    remove,
    completeOccurrence,
    reopenOccurrence,
    skipOccurrence,
    assignOccurrence,
  };
}
