import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useState } from 'react';

import { onSignOut } from '@/features/auth/sign-out';
import type { PlanDate } from '@/features/planner/week';
import { TASKS } from '@/features/tasks/tables';
import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import { applySavedTemplate, fetchSavedTemplates, type SavedTemplate } from './saved-templates';
import { CHECKLISTS } from './tables';

// The last list fetched this session, so names show offline after one online load. Memory only,
// cleared on sign-out.
let cache: { householdId: string; templates: SavedTemplate[] } | null = null;

/** The household's saved templates (Premium), read online, then this session's copy. */
export function useSavedTemplates(householdId: string, enabled: boolean) {
  const cached = cache?.householdId === householdId ? cache.templates : [];
  const [templates, setTemplates] = useState<SavedTemplate[]>(cached);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetchSavedTemplates(householdId).then(
      (list) => {
        cache = { householdId, templates: list };
        if (active) setTemplates(list);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [householdId, enabled, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { templates: enabled ? templates : [], reload };
}

onSignOut(() => {
  cache = null;
});

/**
 * Applies a saved template as a new checklist through the sync layer, offsets from today
 * (FR3-CHK-7): the checklist first, then its tasks. Returns the checklist's ID.
 */
export function useApplySavedTemplate() {
  const writer = useSyncWriter();
  return useCallback(
    async (template: SavedTemplate, today: PlanDate) => {
      const checklistId = randomUUID();
      const apply = applySavedTemplate(template, { checklistId, today });
      await writer.insert(CHECKLISTS.name, checklistId, apply.checklist);
      for (const task of apply.tasks) await writer.insert(TASKS.name, randomUUID(), task);
      // A count only: never the template's name or titles (spec 3.3).
      track('task_template_applied', { items_count: apply.tasks.length });
      return checklistId;
    },
    [writer],
  );
}
