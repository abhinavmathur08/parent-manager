import type { TFunction } from 'i18next';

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

/**
 * A checklist's name: its starter template's text, or the saved template's name when it's known
 * on this device (saved templates are read online), else a generic name.
 */
export function checklistTitle(
  checklist: Pick<ChecklistRow, 'template_id' | 'saved_template_id'>,
  t: TFunction,
  savedNames: ReadonlyMap<string, string> = new Map(),
): string {
  if (checklist.template_id) return t(checklist.template_id);
  return (
    (checklist.saved_template_id && savedNames.get(checklist.saved_template_id)) ||
    t('checklists.savedTitle')
  );
}
