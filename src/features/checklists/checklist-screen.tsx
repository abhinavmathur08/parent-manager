import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { EmptyState } from '@/components/empty-state';
import { ProgressBar } from '@/components/progress-bar';
import { Screen } from '@/components/screen';
import { SectionHeader } from '@/components/section-header';
import { Toast } from '@/components/toast';
import { todayIn } from '@/features/planner/week';
import { useTaskRows } from '@/features/tasks/data';
import { dueLabel, taskTitle } from '@/features/tasks/labels';
import { useTaskLimits } from '@/features/tasks/limits';
import { TaskRow } from '@/features/tasks/task-row';
import { buildTaskView, type TaskItem } from '@/features/tasks/view';
import { useTaskWrites } from '@/features/tasks/writes';
import { useTheme } from '@/hooks/use-theme';
import { track } from '@/lib/analytics';

import { useChecklists } from './data';
import { SaveTemplateSheet } from './save-template-sheet';
import { useSavedTemplates } from './use-saved-templates';
import { checklistProgress, checklistTasks, checklistTitle } from './progress';

export type ChecklistScreenProps = {
  checklistId: string;
  household: { id: string; locale: string; timeZone: string };
  /** Saving as a template is for Premium parents (T12, FR3-CHK-7). */
  isParent: boolean;
  isPremium: boolean;
  /** Opens the Premium sheet for a free household (M-05 sets its trigger). */
  onPremiumRequired: () => void;
  userId: string | null;
  onBack: () => void;
  /** Opens task detail (S-46). */
  onOpenTask: (taskId: string) => void;
};

/**
 * S-48 Checklist (FR3-CHK-6): a started checklist's tasks grouped by due, with progress as
 * "n of m done" in text and a ProgressBar. Read from the local copy, so it opens offline. Its
 * tasks are ordinary tasks, so they show in the Tasks tab too.
 */
export function ChecklistScreen({
  checklistId,
  household,
  userId,
  isParent,
  isPremium,
  onPremiumRequired,
  onBack,
  onOpenTask,
}: ChecklistScreenProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { locale, timeZone } = household;
  const { checklists, loading } = useChecklists();
  const { tasks } = useTaskRows();
  const { upcomingDays } = useTaskLimits();
  const writes = useTaskWrites(userId);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const { templates } = useSavedTemplates(household.id, isPremium);
  const savedNames = new Map(templates.map((template) => [template.id, template.name]));
  const checklist = checklists.find((row) => row.id === checklistId);

  if (!checklist) {
    return (
      <Screen title={t('checklists.screen.title')} onBack={onBack} testID="checklist-missing">
        {loading ? null : (
          <EmptyState
            icon="tasks"
            message={t('checklists.screen.missing')}
            testID="checklist-missing-state"
          />
        )}
      </Screen>
    );
  }

  const items = checklistTasks(tasks, checklist.id);
  const progress = checklistProgress(items);
  const now = new Date();
  const today = todayIn(timeZone, now);
  const view = buildTaskView(items, {
    filter: { kind: 'everyone' },
    userId,
    timeZone,
    now,
    upcomingDays,
  });

  const toggle = (item: TaskItem) => {
    const { task } = item;
    if (task.done) {
      void writes.reopen(task).catch(() => setFailed(true));
      return;
    }
    void writes.complete(task, item.overdue).then(
      () => {
        // Counts only (spec 3.3): the last open item done completes the checklist.
        if (progress.done + 1 === progress.total) {
          track('checklist_completed', { items_count: progress.total });
        }
      },
      () => setFailed(true),
    );
  };

  const row = (item: TaskItem, testID: string) => {
    const due = dueLabel(item.task, item.date, { today, locale, timeZone, t });
    return (
      <TaskRow
        key={item.task.id}
        title={taskTitle(item.task, t)}
        due={due}
        spokenDue={due}
        assignee={null}
        done={item.task.done}
        repeats={false}
        chipLabel={t('tasks.editor.anyone')}
        onToggle={() => toggle(item)}
        onOpen={() => onOpenTask(item.task.id)}
        onAssign={null}
        onTake={null}
        onDelete={null}
        testID={testID}
      />
    );
  };
  const group = (key: string, title: string, list: TaskItem[]) =>
    list.length ? (
      <View key={key} testID={`checklist-${key}`}>
        <SectionHeader title={title} />
        {list.map((item, i) => row(item, `checklist-${key}-${i}`))}
      </View>
    ) : null;

  return (
    <View style={{ flex: 1 }}>
      <Screen
        title={checklistTitle(checklist, t, savedNames)}
        onBack={onBack}
        actions={
          isParent && items.length
            ? [
                {
                  label: t('checklists.save.open'),
                  onPress: () => (isPremium ? setSaving(true) : onPremiumRequired()),
                  testID: 'checklist-save-template',
                },
              ]
            : undefined
        }
        testID="checklist-screen"
      >
        <View style={{ gap: theme.space[4] }}>
          <ProgressBar
            value={progress.done}
            total={progress.total}
            label={t('checklists.screen.progress', { done: progress.done, total: progress.total })}
            variant="linear"
            testID="checklist-progress"
          />
          {progress.total === 0 ? (
            <EmptyState
              icon="tasks"
              message={t('checklists.screen.empty')}
              testID="checklist-empty"
            />
          ) : null}
          {group('overdue', t('tasks.groups.overdue'), view.overdue)}
          {group('today', t('tasks.groups.today'), view.today)}
          {group(
            'upcoming',
            t('tasks.groups.upcoming'),
            view.upcoming.flatMap((d) => d.items),
          )}
          {group(
            'later',
            t('tasks.groups.later'),
            view.later.flatMap((d) => d.items),
          )}
          {group('anytime', t('tasks.groups.anytime'), view.anytime)}
          {group('done', t('checklists.screen.done'), view.done)}
        </View>
      </Screen>
      {saving ? (
        <SaveTemplateSheet
          visible
          householdId={household.id}
          timeZone={timeZone}
          tasks={items}
          initialName={checklistTitle(checklist, t, savedNames)}
          onClose={() => setSaving(false)}
          onSaved={() => {
            setSaving(false);
            setSaved(true);
          }}
          onPremiumRequired={() => {
            setSaving(false);
            onPremiumRequired();
          }}
        />
      ) : null}
      <Toast
        visible={saved}
        message={t('checklists.save.saved')}
        onDismiss={() => setSaved(false)}
        testID="checklist-template-saved"
      />
      <Toast
        visible={failed}
        message={t('tasks.failed')}
        onDismiss={() => setFailed(false)}
        testID="checklist-failed"
      />
    </View>
  );
}
