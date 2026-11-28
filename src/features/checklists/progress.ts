import type { TaskRow } from '@/features/tasks/tables';

import type { ChecklistRow } from './tables';

/** A checklist's tasks: live tasks made from it (FR3-CHK-6). Order is left to the view. */
export function checklistTasks(tasks: readonly TaskRow[], checklistId: string): TaskRow[] {
  return tasks.filter(
    (task) =>
      !task.deleted_at && task.source_kind === 'source.checklist' && task.source_id === checklistId,
  );
}

/** "n of m done" (FR3-CHK-6). */
export function checklistProgress(tasks: readonly TaskRow[]): { done: number; total: number } {
  return { done: tasks.filter((task) => task.done).length, total: tasks.length };
}

/** The household's started checklists, newest first. */
export function liveChecklists(rows: readonly ChecklistRow[]): ChecklistRow[] {
  return rows
    .filter((row) => !row.deleted_at)
    .sort(
      (a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.id.localeCompare(b.id),
    );
}
