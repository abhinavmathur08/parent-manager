import { useSyncedRows } from '@/lib/sync';
import type { SyncRow } from '@/lib/sync/types';

import { SOURCE_TABLES, sourceState, type SourceState } from './sources';
import { TASKS, type TaskRow } from './tables';

export type TaskSourceView = {
  state: SourceState;
  /** The source's row on this device, when the member can open it. */
  row: SyncRow | null;
};

/**
 * A task's source as this device sees it (FR3-LINK-5, R3-ACC-2), from the local copy, so it
 * works offline. Null for a task with no source.
 */
export function useTaskSource(
  task: Pick<TaskRow, 'source_kind' | 'source_id'> | undefined,
  isParent: boolean,
): TaskSourceView | null {
  const table = task?.source_kind ? SOURCE_TABLES[task.source_kind] : undefined;
  // One hook call whatever the kind; a kind with no table reads nothing from it.
  const { rows } = useSyncedRows<SyncRow>(table ?? TASKS.name);
  if (!task?.source_kind || !task.source_id) return null;
  if (!table) return { state: 'hidden', row: null };
  const row = rows.find((r) => r.id === task.source_id);
  const state = sourceState(task.source_kind, row, { isParent });
  return { state, row: state === 'open' ? (row ?? null) : null };
}
