import { wallTime } from '@/features/calendar/repeat';
import {
  addDays,
  startOfWeek,
  todayIn,
  type PlanDate,
  type WeekStart,
} from '@/features/planner/week';

import { isChore, type TaskOccurrenceRow, type TaskRow } from './tables';
import { buildTaskView } from './view';

/**
 * Who's carrying what (S-49, FR3-LOAD-1 to FR3-LOAD-3, D-28): counts per member, worked out on
 * the device from synced rows (FR3-PAY-2). Pure, and it only counts: nothing here ranks,
 * scores or compares members, and members keep the household's order whatever their counts.
 */

export type MemberLoad = {
  userId: string;
  /** Open tasks and chores' next occurrences assigned to them. */
  open: number;
  /** Of those, how many are overdue. */
  overdue: number;
  doneThisWeek: number;
  doneLastWeek: number;
};

export type LoadSummary = {
  /** In the order given, which is the household's. */
  members: MemberLoad[];
  /** Open tasks and occurrences no one is assigned. */
  unassigned: number;
};

export type LoadOptions = {
  timeZone: string;
  weekStart: WeekStart;
  now: Date;
};

/** A done task or occurrence: who did it and the day, in the household's timezone. */
type Completion = { userId: string; date: PlanDate; taskId: string };

function completions(
  tasks: readonly TaskRow[],
  occurrences: readonly TaskOccurrenceRow[],
  timeZone: string,
): Completion[] {
  const live = new Set(tasks.filter((task) => !task.deleted_at).map((task) => task.id));
  const done: Completion[] = [];
  for (const task of tasks) {
    // A chore's completions are its occurrences.
    if (task.deleted_at || isChore(task) || !task.done || !task.done_by || !task.done_at) continue;
    done.push({
      userId: task.done_by,
      date: wallTime(Date.parse(task.done_at), timeZone).date,
      taskId: task.id,
    });
  }
  for (const row of occurrences) {
    if (row.deleted_at || !live.has(row.task_id) || !row.done || !row.done_by || !row.done_at) {
      continue;
    }
    done.push({
      userId: row.done_by,
      date: wallTime(Date.parse(row.done_at), timeZone).date,
      taskId: row.task_id,
    });
  }
  return done;
}

/** This week's and last week's counts for each member (FR3-LOAD-1). Free. */
export function buildLoad(
  tasks: readonly TaskRow[],
  occurrences: readonly TaskOccurrenceRow[],
  memberIds: readonly string[],
  { timeZone, weekStart, now }: LoadOptions,
): LoadSummary {
  const loads = new Map<string, MemberLoad>(
    memberIds.map((userId) => [
      userId,
      { userId, open: 0, overdue: 0, doneThisWeek: 0, doneLastWeek: 0 },
    ]),
  );
  let unassigned = 0;

  // Open items as the Tasks tab sees them: one-off tasks, and each chore's next occurrence.
  const view = buildTaskView(tasks, {
    filter: { kind: 'everyone' },
    userId: null,
    timeZone,
    now,
    upcomingDays: 0,
    occurrences,
    weekStart,
  });
  const open = [
    ...view.overdue,
    ...view.today,
    ...view.upcoming.flatMap((day) => day.items),
    ...view.later.flatMap((day) => day.items),
    ...view.anytime,
  ];
  for (const item of open) {
    if (!item.assigneeUserId) {
      unassigned += 1;
      continue;
    }
    const load = loads.get(item.assigneeUserId);
    if (!load) continue;
    load.open += 1;
    if (item.overdue) load.overdue += 1;
  }

  const thisWeek = startOfWeek(todayIn(timeZone, now), weekStart);
  const lastWeek = addDays(thisWeek, -7);
  const nextWeek = addDays(thisWeek, 7);
  for (const done of completions(tasks, occurrences, timeZone)) {
    const load = loads.get(done.userId);
    if (!load) continue;
    if (done.date >= thisWeek && done.date < nextWeek) load.doneThisWeek += 1;
    else if (done.date >= lastWeek && done.date < thisWeek) load.doneLastWeek += 1;
  }

  return { members: [...loads.values()], unassigned };
}

export type MemberTrend = {
  userId: string;
  /** Done per week, oldest first, matching `weeks`. */
  done: number[];
  /** The chores they did most often in the range, most first, up to 3 (FR3-LOAD-2). */
  chores: { taskId: string; count: number }[];
};

export type Trends = {
  /** Each week's first day, oldest first. */
  weeks: PlanDate[];
  members: MemberTrend[];
};

/** Done tasks per member per week for the last `weeks` weeks, this one included (Premium). */
export function buildTrends(
  tasks: readonly TaskRow[],
  occurrences: readonly TaskOccurrenceRow[],
  memberIds: readonly string[],
  { timeZone, weekStart, now, weeks: count }: LoadOptions & { weeks: number },
): Trends {
  const thisWeek = startOfWeek(todayIn(timeZone, now), weekStart);
  const weeks = Array.from({ length: Math.max(count, 1) }, (_, i) =>
    addDays(thisWeek, -7 * (Math.max(count, 1) - 1 - i)),
  );
  const end = addDays(thisWeek, 7);
  const chores = new Set(tasks.filter(isChore).map((task) => task.id));
  // Ties keep the chores' creation order, never their titles (R3-TASK-2).
  const created = new Map(tasks.map((task) => [task.id, task.created_at ?? '']));
  const trends = new Map<string, { done: number[]; chores: Map<string, number> }>(
    memberIds.map((userId) => [userId, { done: weeks.map(() => 0), chores: new Map() }]),
  );

  for (const done of completions(tasks, occurrences, timeZone)) {
    const trend = trends.get(done.userId);
    if (!trend || done.date < weeks[0] || done.date >= end) continue;
    const week = weeks.findLastIndex((start) => done.date >= start);
    trend.done[week] += 1;
    if (chores.has(done.taskId)) {
      trend.chores.set(done.taskId, (trend.chores.get(done.taskId) ?? 0) + 1);
    }
  }

  return {
    weeks,
    members: memberIds.map((userId) => {
      const trend = trends.get(userId)!;
      return {
        userId,
        done: trend.done,
        chores: [...trend.chores.entries()]
          .map(([taskId, n]) => ({ taskId, count: n }))
          .sort(
            (a, b) =>
              b.count - a.count ||
              (created.get(a.taskId) ?? '').localeCompare(created.get(b.taskId) ?? '') ||
              a.taskId.localeCompare(b.taskId),
          )
          .slice(0, 3),
      };
    }),
  };
}
