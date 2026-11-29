import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { EmptyState } from '@/components/empty-state';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { Text } from '@/components/text';
import { Toast } from '@/components/toast';
import { wallInstant } from '@/features/calendar/editor';
import { useCalendarMembers } from '@/features/calendar/use-members';
import { usePremiumSheet } from '@/features/subscription/premium-sheet';
import { useUndoable } from '@/features/planner/use-undoable';
import { todayIn, toDate, type WeekStart } from '@/features/planner/week';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, formatList, formatTime } from '@/i18n/format';
import type { SyncRow } from '@/lib/sync/types';

import { AssignSheet } from './assign-sheet';
import { useTaskRows } from './data';
import { isPaused, isRotationStopped, nextOpenOccurrence } from './chores';
import { dueLabel, repeatLabel, taskTitle } from './labels';
import { ChoreScopeSheet } from './scope-sheet';
import { sourceLabelKey } from './sources';
import { isPrivateSource, usePrivateEventIds } from './private-source';
import { isChore, type TaskSourceKind } from './tables';
import { useTaskEdit } from './use-task-edit';
import { REMINDER_MINUTES } from './task-editor-sheet';
import { requestTaskDelete } from './task-events';
import { dueDate } from './view';
import { useTaskSource, type TaskSourceView } from './use-task-source';
import { useTaskWrites } from './writes';

export type TaskDetailScreenProps = {
  taskId: string;
  household: { id: string; locale: string; timeZone: string; weekStart?: WeekStart };
  userId: string | null;
  isParent: boolean;
  isPremium: boolean;
  onBack: () => void;
  /** Opens the task's source from its chip (FR3-LINK-5), given its kind and local row. */
  onOpenSource?: (kind: TaskSourceKind, row: SyncRow) => void;
};

/**
 * S-46 task detail (FR3-TASK-7): the title, due, assignee, reminder, notes, repeat and rotation,
 * its source, and who created, last changed and completed it. Complete, assign and delete are
 * here too (FR3-TASK-4, FR3-TASK-5, FR3-TASK-8). Read from the local copy, so it opens offline.
 */
export function TaskDetailScreen({
  taskId,
  household,
  userId,
  isParent,
  isPremium,
  onBack,
  onOpenSource,
}: TaskDetailScreenProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { locale, timeZone } = household;
  const { tasks, occurrences, loading } = useTaskRows();
  const members = useCalendarMembers(household.id);
  const writes = useTaskWrites(userId);
  const { openPremiumSheet } = usePremiumSheet();
  const [assigning, setAssigning] = useState(false);
  const privateEventIds = usePrivateEventIds();
  /** A chore's edit or delete asks "this occurrence" or the whole chore (FR3-CHORE-5). */
  const [scoping, setScoping] = useState<'edit' | 'delete' | null>(null);
  const [error, setError] = useState(false);
  const failed = () => setError(true);
  const undoable = useUndoable(failed);
  const editor = useTaskEdit({
    householdId: household.id,
    locale,
    timeZone,
    userId,
    isParent,
  });
  const task = tasks.find((row) => row.id === taskId);
  const source = useTaskSource(task, isParent);

  if (!task) {
    return (
      <Screen title={t('tasks.detail.title')} onBack={onBack} testID="task-missing">
        {loading ? null : (
          <EmptyState
            icon="tasks"
            message={t('tasks.detail.missing')}
            testID="task-missing-state"
          />
        )}
      </Screen>
    );
  }

  const today = todayIn(timeZone);
  const chore = isChore(task);
  // A chore shows its next open occurrence, and acts on it (FR3-CHORE-2, FR3-CHORE-3).
  const open = chore
    ? nextOpenOccurrence(task, occurrences, {
        timeZone,
        weekStart: household.weekStart ?? 1,
        today,
      })
    : null;
  const date = open ? open.originalDate : chore ? null : dueDate(task, timeZone);
  const dueAt = open ? open.dueAt : chore ? null : task.due_at;
  const assigneeId = open ? open.assigneeUserId : task.assignee_user_id;
  const isDone = chore ? open === null : task.done;
  const history = chore
    ? occurrences
        .filter((row) => row.task_id === task.id && (row.done || row.skipped))
        .sort((a, b) => b.original_date.localeCompare(a.original_date))
    : [];
  const nameOf = (id: string | null): string => {
    // A cleared ID is a member who deleted their account (FR3-PRIV-2).
    if (!id) return t('tasks.detail.formerMember');
    if (id === userId) return t('tasks.detail.you');
    return members.find((m) => m.userId === id)?.displayName ?? t('tasks.assignee.member');
  };
  const when = (instant: string | null) =>
    instant
      ? t('tasks.due.dateTime', {
          date: formatDate(new Date(instant), locale, { month: 'short', day: 'numeric', timeZone }),
          time: formatTime(new Date(instant), locale, timeZone),
        })
      : '';
  const canEdit = isParent || task.created_by === userId;
  const assignable = members.filter(
    (m) => m.userId !== userId && (m.role === 'parent' || (isParent && isPremium)),
  );
  const mayAssign =
    !isDone && (canEdit || assigneeId === userId) && !(task.shared && !assigneeId && !isParent);

  const reminder = task.reminder
    ? t(`tasks.editor.reminders.${task.reminder.slice('reminder.'.length)}`, {
        time: formatTime(
          wallInstant(date ?? today, REMINDER_MINUTES[task.reminder] ?? 0, timeZone),
          locale,
          timeZone,
        ),
      })
    : t('tasks.editor.reminders.none');
  const rotation = task.rotation_user_ids?.length
    ? formatList(task.rotation_user_ids.map(nameOf), locale)
    : null;
  const shortDate = (day: string) =>
    formatDate(toDate(day), locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });

  const remove = () => {
    onBack();
    // The list holds it behind its undo bar; if it isn't mounted, write it now.
    if (!requestTaskDelete(task.id)) void writes.remove(task).catch(failed);
  };
  /** "This occurrence": skip it, with undo; the next one comes up (FR3-TASK-8). */
  const skip = (viaDelete = false) => {
    if (!open) return;
    void writes.skipOccurrence(open, viaDelete).catch(failed);
    undoable.hold({
      message: t('tasks.skipped'),
      hidden: [],
      commit: async () => undefined,
      undo: () => writes.reopenOccurrence(open.id, true),
    });
  };
  const toggle = () => {
    if (open) {
      void writes.completeOccurrence(task, open, date !== null && date < today).catch(failed);
      undoable.hold({
        message: t('tasks.completed'),
        hidden: [],
        commit: async () => undefined,
        undo: () => writes.reopenOccurrence(open.id),
      });
      return;
    }
    void (
      task.done ? writes.reopen(task) : writes.complete(task, date !== null && date < today)
    ).catch(failed);
  };

  return (
    <View style={{ flex: 1 }}>
      <Screen title={taskTitle(task, t)} onBack={onBack} hasTabBar testID="task-detail">
        <View style={{ gap: theme.space[1] }}>
          <ListRow
            title={t('tasks.editor.due')}
            variant="value"
            value={
              dueLabel({ due_at: dueAt }, date, { today, locale, timeZone, t }) ??
              t(chore ? 'tasks.detail.choreEnded' : 'tasks.groups.anytime')
            }
            testID="task-detail-due"
          />
          <ListRow
            title={t('tasks.editor.assignee')}
            variant="value"
            accessibilityHint={mayAssign ? t('tasks.detail.assignHint') : undefined}
            value={assigneeId ? nameOf(assigneeId) : t('tasks.editor.anyone')}
            onPress={mayAssign ? () => setAssigning(true) : undefined}
            testID="task-detail-assignee"
          />
          <ListRow
            title={t('tasks.editor.reminder')}
            variant="value"
            value={reminder}
            testID="task-detail-reminder"
          />
          {chore ? (
            <ListRow
              title={t('tasks.detail.repeat')}
              variant="value"
              value={repeatLabel(task, t, locale)}
              testID="task-detail-repeat"
            />
          ) : null}
          {rotation ? (
            <ListRow
              title={t('tasks.detail.turns')}
              variant="value"
              value={t('tasks.detail.rotation', { members: rotation })}
              testID="task-detail-rotation"
            />
          ) : null}
          {chore && (isPaused(task) || isRotationStopped(task)) ? (
            // What a lapse left of the chore (FR3-CHORE-6), and Premium to restart it.
            <View style={{ gap: theme.space[2] }} testID="task-detail-lapse">
              <Text color="textSecondary">
                {t(isPaused(task) ? 'tasks.detail.paused' : 'tasks.detail.turnsStopped')}
              </Text>
              {isParent ? (
                <Button
                  variant="secondary"
                  label={t('tasks.editor.seePremium')}
                  onPress={() =>
                    openPremiumSheet(isPaused(task) ? 'recurring_chore' : 'chore_rotation')
                  }
                  testID="task-detail-lapse-premium"
                />
              ) : null}
            </View>
          ) : null}
          {task.source_kind && source ? (
            <SourceRow
              kind={task.source_kind}
              source={source}
              onOpen={onOpenSource}
              testID="task-detail-source"
            />
          ) : null}
        </View>

        {task.notes ? (
          <View style={{ gap: theme.space[1] }}>
            <Text variant="label" accessibilityRole="header">
              {t('tasks.editor.notes')}
            </Text>
            <Text testID="task-detail-notes">{task.notes}</Text>
          </View>
        ) : null}

        <View style={{ gap: theme.space[1] }} testID="task-detail-history">
          <Text color="textSecondary">
            {t('tasks.detail.created', {
              name: nameOf(task.created_by),
              when: when(task.created_at),
            })}
          </Text>
          {task.updated_by && task.updated_at !== task.created_at ? (
            <Text color="textSecondary">
              {t('tasks.detail.changed', {
                name: nameOf(task.updated_by),
                when: when(task.updated_at),
              })}
            </Text>
          ) : null}
          {task.done && !chore ? (
            <Text color="textSecondary" testID="task-detail-completed">
              {t('tasks.detail.completed', {
                name: nameOf(task.done_by),
                when: when(task.done_at),
              })}
            </Text>
          ) : null}
        </View>

        {chore ? (
          // Each occurrence done or skipped, with who and when (FR3-CHORE-3).
          <View style={{ gap: theme.space[1] }} testID="task-detail-chore-history">
            <Text variant="label" accessibilityRole="header">
              {t('tasks.detail.choreHistory')}
            </Text>
            {history.length ? (
              history.map((row, i) => (
                <Text key={row.id} color="textSecondary" testID={`task-detail-occurrence-${i}`}>
                  {row.done
                    ? t('tasks.detail.occurrenceDone', {
                        date: shortDate(row.original_date),
                        name: nameOf(row.done_by),
                      })
                    : t('tasks.detail.occurrenceSkipped', {
                        date: shortDate(row.original_date),
                        name: nameOf(row.skipped_by),
                      })}
                </Text>
              ))
            ) : (
              <Text color="textSecondary">{t('tasks.detail.choreHistoryEmpty')}</Text>
            )}
          </View>
        ) : null}

        <View style={{ gap: theme.space[2] }}>
          {!chore || open ? (
            <Button
              label={t(isDone ? 'tasks.actions.reopen' : 'tasks.actions.complete')}
              icon={isDone ? undefined : 'check'}
              onPress={toggle}
              fullWidth
              testID="task-detail-toggle"
            />
          ) : null}
          {open && (canEdit || assigneeId === userId) ? (
            <Button
              variant="secondary"
              label={t('tasks.actions.skip')}
              onPress={() => skip()}
              fullWidth
              testID="task-detail-skip"
            />
          ) : null}
          {canEdit ? (
            <Button
              variant="secondary"
              label={t('tasks.actions.edit')}
              onPress={() =>
                open ? setScoping('edit') : editor.edit(task, taskTitle(task, t), null)
              }
              fullWidth
              testID="task-detail-edit"
            />
          ) : null}
          {canEdit ? (
            <Button
              variant="secondary"
              label={t('tasks.actions.delete')}
              onPress={() => (open ? setScoping('delete') : remove())}
              fullWidth
              testID="task-detail-delete"
            />
          ) : null}
        </View>
      </Screen>
      <AssignSheet
        visible={assigning}
        current={assigneeId}
        userId={userId}
        assignable={assignable}
        privateSource={isPrivateSource(task, privateEventIds)}
        onPick={(id, role) => {
          // On a chore, only this occurrence (FR3-CHORE-4).
          void (
            open
              ? writes.assignOccurrence(open, id, role, 'detail')
              : writes.assign(task, id, role, 'detail')
          ).catch(failed);
          setAssigning(false);
        }}
        onClose={() => setAssigning(false)}
      />
      <ChoreScopeSheet
        action={scoping}
        onPick={(scope) => {
          setScoping(null);
          if (scoping === 'delete') {
            if (scope === 'one') skip(true);
            else remove();
          } else if (scope === 'one') {
            // One occurrence stores only who does it, and whether it's skipped (R3-CHORE-1).
            setAssigning(true);
          } else if (open) {
            editor.edit(task, taskTitle(task, t), open.originalDate);
          }
        }}
        onClose={() => setScoping(null)}
      />
      {editor.sheet}
      <Toast
        visible={undoable.current !== null}
        message={undoable.current?.message ?? ''}
        variant="undo"
        actionLabel={t('tasks.undo')}
        onAction={undoable.undo}
        onDismiss={undoable.settle}
        testID="task-detail-undo"
      />
      <Toast
        visible={error}
        message={t('tasks.failed')}
        onDismiss={() => setError(false)}
        testID="task-detail-failed"
      />
    </View>
  );
}

/**
 * The task's source (FR3-LINK-5): its kind, such as "From the list", which opens it. A deleted
 * source says it's no longer available, and one the member can't see shows only its kind, with
 * no title, and opens nothing (R3-ACC-2).
 */
function SourceRow({
  kind,
  source,
  onOpen,
  testID,
}: {
  kind: TaskSourceKind;
  source: TaskSourceView;
  onOpen?: (kind: TaskSourceKind, row: SyncRow) => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const { row } = source;
  // An event the member can see is named; one they can't shows only its kind (R3-ACC-2).
  const label =
    kind === 'source.event' && typeof row?.title === 'string'
      ? t('tasks.source.eventTitled', { title: row.title })
      : t(sourceLabelKey(kind));
  const open = row && onOpen ? () => onOpen(kind, row) : undefined;
  return (
    <ListRow
      title={t('tasks.detail.source')}
      variant="value"
      value={source.state === 'gone' ? t('tasks.source.gone', { source: label }) : label}
      accessibilityHint={open ? t('tasks.source.openHint') : undefined}
      onPress={open}
      testID={testID}
    />
  );
}
