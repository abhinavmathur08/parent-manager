import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { useCalendarMembers } from '@/features/calendar/use-members';
import { todayIn, type PlanDate } from '@/features/planner/week';
import { useEntitlement } from '@/features/subscription/entitlement';
import { usePremiumSheet } from '@/features/subscription/premium-sheet';
import { useDraftState } from '@/hooks/use-draft-state';
import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import { useTaskRows } from './data';
import { draftFromTask, editValues, type TaskDraft } from './editor';
import { useTaskLimits } from './limits';
import { isPrivateSource, usePrivateEventIds } from './private-source';
import { isChore, TASKS, type TaskRow } from './tables';
import { TaskEditorSheet, type TaskPremiumTrigger } from './task-editor-sheet';
import type { TaskEditorOptions } from './use-task-editor';

/** The edit's draft key: the sheet comes back as it was after a restart (NFR-A11Y-8). */
export const TASK_EDIT_DRAFT_KEY = 'tasks:task:edit';

type Stored = { open: boolean; taskId: string | null; title: string; draft: TaskDraft | null };

/**
 * Editing a saved task in S-45, from task detail. For a chore this is "this and future ones"
 * (FR3-CHORE-5): the draft starts from its next open occurrence, and the done and skipped
 * occurrences already stored stay as they were. Written through the sync layer, so it works
 * offline (FR3-TASK-6).
 */
export function useTaskEdit({
  householdId,
  locale,
  timeZone,
  userId,
  isParent,
  onPremium,
}: TaskEditorOptions) {
  const { t } = useTranslation();
  const writer = useSyncWriter();
  const { isPremium } = useEntitlement();
  const { openPremiumSheet } = usePremiumSheet();
  const members = useCalendarMembers(householdId);
  const { tasks } = useTaskRows();
  const { freeChores } = useTaskLimits();
  const privateEventIds = usePrivateEventIds();
  const [stored, setStored, clear] = useDraftState<Stored>(TASK_EDIT_DRAFT_KEY, {
    open: false,
    taskId: null,
    title: '',
    draft: null,
  });
  const [saving, setSaving] = useState(false);
  const task = tasks.find((row) => row.id === stored.taskId) ?? null;

  /** Opens the editor on a task; `from` is a chore's next open occurrence. */
  const edit = (row: TaskRow, title: string, from: PlanDate | null) =>
    setStored({
      open: true,
      taskId: row.id,
      title,
      draft: {
        ...draftFromTask(row, title, timeZone, from),
        // A task made from a private event, such as one from its notes, notes it again when
        // shared or given to a helper (FR3-LINK-2, SR3-L1).
        privateSource: isPrivateSource(row, privateEventIds),
      },
    });

  const save = async () => {
    const draft = stored.draft;
    if (!draft || !task || saving) return;
    setSaving(true);
    try {
      const values = editValues(task, draft, stored.title, timeZone);
      await writer.update(TASKS.name, task.id, values);
      if (!isChore(task) && isChore(values)) {
        track('chore_created', {
          mode: values.after_done_days !== null ? 'after_done' : 'schedule',
          rotation_count: values.rotation_user_ids?.length ?? 0,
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

  // Other running chores toward the free cap (FR3-CHORE-7); a chore already counts itself.
  const otherChores = tasks.filter(
    (row) => isChore(row) && !row.paused && row.id !== task?.id,
  ).length;
  const sheet =
    stored.draft && task ? (
      <TaskEditorSheet
        visible={stored.open}
        draft={stored.draft}
        onChange={(draft) => setStored({ ...stored, open: true, draft })}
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
        choreCap={{ reached: otherChores >= freeChores, limit: freeChores }}
        onPremium={premium}
        heading={t(isChore(task) ? 'tasks.editor.editChoreTitle' : 'tasks.editor.editTitle')}
      />
    ) : null;

  return { edit, sheet };
}
