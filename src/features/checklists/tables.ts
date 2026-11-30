import { stableId } from '@/lib/sync/stable-id';
import type { SyncRow, SyncTableDefinition } from '@/lib/sync/types';

/**
 * Started checklists in the household sync layer (K-02.1, R3-CHK-2, NFR3-OFF-1). A plain
 * definition with no app imports, so the two-device harness can use it too. `sync.ts`
 * registers it. Parents only: helpers never receive a row (spec section 2, T11). Scoped
 * (C-01.3), so a parent changed to family member or caregiver loses the rows from their device
 * (SR3-L3, R3-ACC-3).
 */
export const CHECKLISTS = {
  name: 'checklists',
  scoped: true,
  columns: {
    template_id: 'text',
    saved_template_id: 'text',
    anchor_date: 'text',
    started_by: 'text',
  },
} as const satisfies SyncTableDefinition;

export type ChecklistRow = SyncRow & {
  /** A starter template's ID, such as `checklist.newborn.first_weeks` (R3-CHK-1), or null. */
  template_id: string | null;
  /** Or the household's saved template it was applied from (K-03, FR3-CHK-7). */
  saved_template_id: string | null;
  /** The day due offsets count from, `YYYY-MM-DD` in the household's timezone (FR3-CHK-4). */
  anchor_date: string;
  /** Set by the server. */
  started_by: string | null;
};

/**
 * A dismissed checklist suggestion, one per household and template (FR3-CHK-2). Parents only,
 * and scoped like `CHECKLISTS`.
 */
export const CHECKLIST_DISMISSALS = {
  name: 'checklist_dismissals',
  scoped: true,
  columns: {
    template_id: 'text',
    dismissed_by: 'text',
  },
} as const satisfies SyncTableDefinition;

export type ChecklistDismissalRow = SyncRow & { template_id: string; dismissed_by: string | null };

/** The same on every device, so two parents dismissing offline write one row. */
export function dismissalId(householdId: string, templateId: string): string {
  return stableId('checklist_dismissal', householdId, templateId);
}
