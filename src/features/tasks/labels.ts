import type { TFunction } from 'i18next';

import { parseRepeat } from '@/features/calendar/repeat';
import { addDays, daysBetween, toDate, type PlanDate } from '@/features/planner/week';
import { formatDate, formatList, formatNumber, formatRelativeDay, formatTime } from '@/i18n/format';

import type { TaskRow } from './tables';

const DAY_FORMAT: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
};

/** A day's label: "Today", "Tomorrow" or "Yesterday" from Intl, else "Fri, Dec 4" (NFR3-L10N-1). */
export function dayLabel(date: PlanDate, today: PlanDate, locale: string): string {
  return (
    formatRelativeDay(daysBetween(today, date), locale) ??
    formatDate(toDate(date), locale, DAY_FORMAT)
  );
}

/**
 * When a task is due, in the household's timezone (FR3-TASK-3): the day, plus the time for a
 * timed task. Null for Anytime.
 */
export function dueLabel(
  task: Pick<TaskRow, 'due_at'>,
  date: PlanDate | null,
  options: { today: PlanDate; locale: string; timeZone: string; t: TFunction },
): string | null {
  if (!date) return null;
  const day = dayLabel(date, options.today, options.locale);
  if (!task.due_at) return day;
  const time = formatTime(new Date(task.due_at), options.locale, options.timeZone);
  return options.t('tasks.due.dateTime', { date: day, time });
}

/**
 * A task's title: the member's text, or an unedited checklist item's text from the locale
 * files by its ID (R3-TASK-2).
 */
export function taskTitle(task: Pick<TaskRow, 'title' | 'template_item_id'>, t: TFunction): string {
  if (task.title) return task.title;
  return task.template_item_id
    ? t(task.template_item_id, { defaultValue: t('tasks.untitled') })
    : '';
}

/** 1970-01-05 was a Monday, so ISO weekday `d` is that date plus `d - 1` days. */
const MONDAY = '1970-01-05';

/**
 * How a chore repeats (FR3-CHORE-1): "Every week on Mon and Thu", or "3 days after it's done".
 * Weekday names come from Intl in the household's locale (NFR3-L10N-1).
 */
export function repeatLabel(
  task: Pick<TaskRow, 'repeat' | 'after_done_days'>,
  t: TFunction,
  locale: string,
): string {
  if (task.after_done_days != null) {
    const count = task.after_done_days;
    return t('tasks.repeat.afterDone', { count, formatted: formatNumber(count, locale) });
  }
  const rule = parseRepeat(task.repeat);
  if (!rule) return t('tasks.row.repeats');
  const every = t(
    `calendar.repeat.${rule.freq === 'weekly' && rule.interval === 2 ? 'biweekly' : rule.freq}`,
  );
  if (!rule.weekdays) return every;
  const days = [...rule.weekdays]
    .sort((a, b) => a - b)
    .map((day) =>
      formatDate(toDate(addDays(MONDAY, day - 1)), locale, { weekday: 'short', timeZone: 'UTC' }),
    );
  return t('tasks.repeat.weeklyOn', { every, days: formatList(days, locale) });
}
