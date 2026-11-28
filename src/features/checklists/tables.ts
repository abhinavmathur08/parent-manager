import type { SyncRow, SyncTableDefinition } from '@/lib/sync/types';

/**
 * Started checklists in the household sync layer (K-02.1, R3-CHK-2, NFR3-OFF-1). A plain
 * definition with no app imports, so the two-device harness can use it too. `sync.ts`
 * registers it. Parents only: helpers never receive a row (spec section 2, T11).
 */
export const CHECKLISTS = {
  name: 'checklists',
  columns: {
    template_id: 'text',
    anchor_date: 'text',
    started_by: 'text',
  },
} as const satisfies SyncTableDefinition;

export type ChecklistRow = SyncRow & {
  /** A starter template's ID, such as `checklist.newborn.first_weeks` (R3-CHK-1). */
  template_id: string;
  /** The day due offsets count from, `YYYY-MM-DD` in the household's timezone (FR3-CHK-4). */
  anchor_date: string;
  /** Set by the server. */
  started_by: string | null;
};
