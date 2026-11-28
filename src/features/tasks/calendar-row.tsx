import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet } from 'react-native';

import { PRESSED_OPACITY } from '@/components/focus-ring';
import { Icon } from '@/components/icon';
import { Text } from '@/components/text';
import { toDate, type PlanDate } from '@/features/planner/week';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, type AppLocale } from '@/i18n';

import { useTaskRows } from './data';
import type { TaskRow } from './tables';
import { dueDate } from './view';

/**
 * Open tasks due on each day in the household's timezone (FR3-LINK-7). Counted from the
 * member's local copy, which holds only the tasks they can see (R3-ACC-1), so a helper's count
 * never includes a parent's private task. Done tasks and tasks with no due aren't counted.
 */
export function taskCountsByDate(
  tasks: readonly TaskRow[],
  timeZone: string,
): Map<PlanDate, number> {
  const counts = new Map<PlanDate, number>();
  for (const task of tasks) {
    if (task.deleted_at || task.done) continue;
    const date = dueDate(task, timeZone);
    if (date) counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  return counts;
}

/** Each day's count of open tasks the member can see, from the local copy (FR3-LINK-7). */
export function useCalendarTaskCounts(timeZone: string): Map<PlanDate, number> {
  const { tasks } = useTaskRows();
  return useMemo(() => taskCountsByDate(tasks, timeZone), [tasks, timeZone]);
}

const DAY_FORMAT = { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' } as const;

/**
 * A day's tasks as one compact row in the Calendar tab, like its meals (FR3-LINK-7, FR2-CAL-5):
 * the count only, never a title. Tapping it opens the Tasks tab on that day. Nothing renders on
 * a day with none.
 */
export function TasksDueRow({
  date,
  count,
  locale,
  onOpen,
}: {
  date: PlanDate;
  count: number | undefined;
  locale: AppLocale;
  onOpen?: (date: PlanDate) => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (!count) return null;
  const text = t('calendar.tasks.count', { count });
  return (
    <Pressable
      onPress={onOpen ? () => onOpen(date) : undefined}
      disabled={!onOpen}
      accessibilityRole={onOpen ? 'button' : undefined}
      accessibilityLabel={t('calendar.tasks.label', {
        day: formatDate(toDate(date), locale, DAY_FORMAT),
        count,
      })}
      accessibilityHint={onOpen ? t('calendar.tasks.hint') : undefined}
      testID={`calendar-tasks-${date}`}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: theme.layout.minTarget,
          gap: theme.space[2],
          paddingHorizontal: theme.space[3],
          paddingVertical: theme.space[2],
          borderRadius: theme.radius.card,
          backgroundColor: theme.color.surfaceAlt,
        },
        pressed && { opacity: PRESSED_OPACITY },
      ]}
    >
      <Icon name="tasks" size="sm" color="textSecondary" />
      <Text variant="caption" style={styles.grow}>
        {text}
      </Text>
      {onOpen ? <Icon name="forward" size="sm" color="textSecondary" /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  grow: { flex: 1 },
});
