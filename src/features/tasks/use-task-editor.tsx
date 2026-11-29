import { randomUUID } from 'expo-crypto';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { useCalendarMembers } from '@/features/calendar/use-members';
import { todayIn } from '@/features/planner/week';
import { useEntitlement } from '@/features/subscription/entitlement';
import { usePremiumSheet } from '@/features/subscription/premium-sheet';
import { useDraftState } from '@/hooks/use-draft-state';
import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import { useTheme } from '@/hooks/use-theme';

import { useTaskRows } from './data';
import {
  assigneeRole,
  newTaskDraft,
  prefilledDraft,
  taskValues,
  type TaskDraft,
  type TaskPrefill,
} from './editor';
import { useTaskLimits } from './limits';
import { sourceAnalytics } from './sources';
import { isChore, TASKS } from './tables';
import { TaskEditorSheet, type TaskPremiumTrigger } from './task-editor-sheet';

/** The new task's draft key: what's typed, and whether the sheet is open, survive a restart. */
export const TASK_DRAFT_KEY = 'tasks:task:new';

type Stored = { open: boolean; draft: TaskDraft | null };

export type TaskEditorOptions = {
  householdId: string;
  locale: string;
  timeZone: string;
  userId: string | null;
  isParent: boolean;
  /** Where the draft is kept: tasks made from other modules use their own (FR3-LINK-1). */
  draftKey?: string;
  /**
   * Replaces opening the Premium sheet for a repeat past the free cap, turns or sharing with
   * helpers (FR3-PAY-1). By default the editor closes, keeping the draft, and the sheet opens.
   */
  onPremium?: (trigger: TaskPremiumTrigger) => void;
};

/**
 * The task editor sheet (S-45) and its draft, kept on the device so the sheet comes back as it
 * was after the app is killed (NFR-A11Y-8). Saving writes through the sync layer, so it works
 * offline and reaches the partner within 2 seconds online (FR3-TASK-6).
 */
export function useTaskEditor({
  householdId,
  locale,
  timeZone,
  userId,
  isParent,
  draftKey = TASK_DRAFT_KEY,
  onPremium,
}: TaskEditorOptions) {
  const { t } = useTranslation();
  const theme = useTheme();
  const writer = useSyncWriter();
  const { isPremium } = useEntitlement();
  const { openPremiumSheet } = usePremiumSheet();
  const members = useCalendarMembers(householdId);
  const { tasks } = useTaskRows();
  const { freeChores } = useTaskLimits();
  // Running chores toward the free cap; paused ones don't count (FR3-CHORE-7). The server
  // counts them too.
  const chores = tasks.filter((row) => isChore(row) && !row.paused).length;
  const [stored, setStored, clear] = useDraftState<Stored>(draftKey, {
    open: false,
    draft: null,
  });
  const [saving, setSaving] = useState(false);

  /**
   * Opens a new task, or the unsaved one left from before. With a prefill (FR3-LINK-1), opens a
   * new task made from that source instead. Pass `afterSheet` when closing another sheet first:
   * two modals can't show at once, so it waits for that sheet's closing animation.
   */
  const open = (prefill?: TaskPrefill, options?: { afterSheet?: boolean }) => {
    const show = () =>
      setStored((s) => {
        const fresh = newTaskDraft(new Date(), timeZone, userId, isParent);
        return {
          open: true,
          draft: prefill ? prefilledDraft(fresh, prefill) : (s.draft ?? fresh),
        };
      });
    if (options?.afterSheet) setTimeout(show, theme.motion.base + 120);
    else show();
  };

  const save = async () => {
    const draft = stored.draft;
    if (!draft || saving) return;
    setSaving(true);
    try {
      const values = taskValues(draft, timeZone, userId);
      await writer.insert(TASKS.name, randomUUID(), values);
      // Fixed values and booleans only: never the title, notes or names (NFR3-SEC-2).
      track('task_created', {
        source: sourceAnalytics(values.source_kind),
        has_due: draft.due !== 'none',
        has_time: draft.due === 'time',
        assignee_role: assigneeRole(
          draft.assigneeUserId,
          userId,
          (id) => members.find((m) => m.userId === id)?.role,
        ),
        shared: draft.shared,
        repeats: isChore(values),
        reminder: values.reminder !== null,
      });
      if (isChore(values)) {
        track('chore_created', {
          mode: values.after_done_days !== null ? 'after_done' : 'schedule',
          rotation_count: values.rotation_user_ids?.length ?? 0,
        });
      }
      if (values.reminder) {
        track('task_reminder_set', {
          offset: values.reminder.replace('reminder.', '') as 'at_time' | 'morning' | 'day_before',
        });
      }
      clear();
    } catch {
      Alert.alert(t('tasks.editor.failed'));
    } finally {
      setSaving(false);
    }
  };

  // Two modals can't show at once: the editor closes, keeping its draft, then the sheet opens.
  const premium = (trigger: TaskPremiumTrigger) => {
    if (onPremium) return onPremium(trigger);
    setStored((s) => ({ ...s, open: false }));
    openPremiumSheet(trigger, { afterSheet: true });
  };

  const sheet = stored.draft ? (
    <TaskEditorSheet
      visible={stored.open}
      draft={stored.draft}
      onChange={(draft) => setStored({ open: true, draft })}
      onSave={() => void save()}
      onClose={clear}
      locale={locale}
      timeZone={timeZone}
      today={todayIn(timeZone)}
      userId={userId}
      isParent={isParent}
      isPremium={isPremium}
      members={members}
      saving={saving}
      choreCap={{ reached: chores >= freeChores, limit: freeChores }}
      onPremium={premium}
    />
  ) : null;

  return { open, sheet };
}
