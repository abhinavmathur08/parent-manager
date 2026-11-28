import { randomUUID } from 'expo-crypto';
import { useCallback } from 'react';

import type { DueMonth } from '@/features/people/codes';
import type { PlanDate } from '@/features/planner/week';
import { TASKS } from '@/features/tasks/tables';
import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import { startChecklist } from './start';
import { CHECKLISTS } from './tables';
import type { StarterTemplate } from './templates';

/**
 * Starts a starter checklist through the sync layer, so it works offline (NFR3-OFF-1) and the
 * partner sees its tasks within 2 seconds online: the checklist row first, then one task per
 * kept item (FR3-CHK-3). Returns the checklist's ID.
 */
export function useStartChecklist() {
  const writer = useSyncWriter();
  return useCallback(
    async (
      template: StarterTemplate,
      options: { removed: ReadonlySet<string>; today: PlanDate; dueMonth: DueMonth | null },
    ) => {
      const checklistId = randomUUID();
      const start = startChecklist(template, { ...options, checklistId });
      await writer.insert(CHECKLISTS.name, checklistId, start.checklist);
      for (const task of start.tasks) {
        await writer.insert(TASKS.name, randomUUID(), task);
      }
      // Counts only: never the template, its items or the household's stage (spec 3.3, AS3-3).
      track('checklist_started', {
        items_count: start.itemsCount,
        items_removed_count: start.removedCount,
      });
      return checklistId;
    },
    [writer],
  );
}
