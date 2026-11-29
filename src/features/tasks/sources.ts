import type { TaskRow, TaskSourceKind } from './tables';

/**
 * What a task's source chip on task detail shows (FR3-LINK-5, R3-ACC-2):
 * - `open`: the source is on this device and the member can open it.
 * - `gone`: the source was deleted, so the chip says it's no longer available. The task stays
 *   (R3-LINK-1).
 * - `hidden`: the member can't see the source, so the chip shows only its kind, with no title,
 *   and opens nothing.
 */
export type SourceState = 'open' | 'gone' | 'hidden';

/** A source row as the device's local copy has it, or undefined when it has none. */
export type SourceRow = { deleted_at: string | null } | undefined;

/**
 * Kinds whose rows reach only the members who can see them (events and documents, D-16). For
 * those, a row missing from a helper's copy may only be hidden from them, so it isn't called
 * deleted. Plan entries and list items reach every member of the household.
 */
const SCOPED_KINDS: readonly TaskSourceKind[] = ['source.event', 'source.document'];

export function sourceState(
  kind: TaskSourceKind,
  row: SourceRow,
  options: { isParent: boolean },
): SourceState {
  if (row && !row.deleted_at) return 'open';
  if (row) return 'gone';
  return SCOPED_KINDS.includes(kind) && !options.isParent ? 'hidden' : 'gone';
}

/** The chip's kind label key: "From the plan", "From the list" and so on (FR3-LINK-5). */
export function sourceLabelKey(kind: TaskSourceKind): string {
  return `tasks.source.${kind.slice('source.'.length)}`;
}

/** `task_created`'s `source`: a fixed value, never the source's ID or title. */
export function sourceAnalytics(
  source: Pick<TaskRow, 'source_kind'>['source_kind'],
): 'manual' | 'plan_entry' | 'grocery_item' | 'event' | 'document' | 'checklist' {
  if (!source) return 'manual';
  return source.slice('source.'.length) as ReturnType<typeof sourceAnalytics>;
}

/**
 * The local table each source kind's rows are in. A checklist source is the task's own
 * template, with nothing to open.
 */
export const SOURCE_TABLES: Partial<Record<TaskSourceKind, string>> = {
  'source.plan_entry': 'plan_entries',
  'source.grocery_item': 'grocery_items',
  'source.event': 'events',
  'source.document': 'documents',
};
