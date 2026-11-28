import { useMemo } from 'react';

import { useSyncedRows } from '@/lib/sync';

import { liveChecklists } from './progress';
import { CHECKLISTS, type ChecklistRow } from './tables';

/** The household's started checklists from the local copy, so they read offline. */
export function useChecklists() {
  const { rows, loading } = useSyncedRows<ChecklistRow>(CHECKLISTS.name);
  return { checklists: useMemo(() => liveChecklists(rows), [rows]), loading };
}
