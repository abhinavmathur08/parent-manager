/**
 * The chore engine (T-03.1, FR3-CHORE-1, FR3-CHORE-2, FR3-CHORE-4, R3-CHORE-1 to R3-CHORE-3).
 *
 * A chore is a task with a repeat. Its occurrences are worked out here, on the device, from the
 * task and its stored occurrence rows, and never stored except those done, skipped or reassigned
 * (R3-CHORE-1). An occurrence is named by its original date in the household's timezone, so
 * every device names it the same (R3-CHORE-2, `occurrenceId`).
 *
 * Two modes (FR3-CHORE-1):
 * - **On a schedule:** the calendar's repeat rule (`parseRepeat`), expanded by the calendar's
 *   `expandOccurrences` from the chore's first due date, so count, until and "every 2 weeks"
 *   behave as for events.
 * - **After it's done:** every N days from the last completion or skip. Only the next occurrence is
 *   known; later ones are projected as if each were done on its day.
 *
 * A timed chore keeps its wall time in the household's timezone across daylight-saving changes.
 *
 * Only the next open occurrence shows in the Tasks tab (FR3-CHORE-2): it's the latest occurrence
 * on or before today after the last done or skipped one, so missed ones collapse into one, or
 * else the first one after today.
 *
 * Rotation (D-26): each occurrence goes to the member after whoever did the last done one;
 * skipping keeps the turn, and reassigning one occurrence changes only that one (R3-CHORE-3).
 *
 * A lapse (FR3-CHORE-6) is the server's to decide; it marks the task and this follows the marks.
 * `lapsed_at` stops the rotation, keeping the turn it had then. `paused` keeps only the occurrence
 * open at `lapsed_at`, until it's done or skipped. `resume_on` is where a resumed chore starts
 * again, so occurrences missed while paused never come back as overdue.
 * Pure, so every device computes the same answer from the same synced rows. Dates in the
 * household's timezone are read with the calendar's cached formatter, since building one for
 * each chore costs more than expanding it (NFR3-PERF-2).
 */
import { expandOccurrences, parseRepeat, wallTime, zonedInstant } from '@/features/calendar/repeat';
import {
  addDays,
  daysBetween,
  toDate,
  type PlanDate,
  type WeekStart,
} from '@/features/planner/week';

import { isChore, occurrenceId, type TaskOccurrenceRow, type TaskRow } from './tables';

export type ChoreTask = Pick<
  TaskRow,
  | 'id'
  | 'due_date'
  | 'due_at'
  | 'repeat'
  | 'after_done_days'
  | 'assignee_user_id'
  | 'rotation_user_ids'
> &
  Partial<Pick<TaskRow, 'lapsed_at' | 'lapse_turn_user_id' | 'paused' | 'paused_at' | 'resume_on'>>;

export type ChoreMode = 'schedule' | 'after_done';

export type ChoreOccurrence = {
  /** The stored row's ID, or the one it gets when first touched (R3-CHORE-2). */
  id: string;
  taskId: string;
  /** Names the occurrence: its original date in the household's timezone. */
  originalDate: PlanDate;
  /** The instant it's due, for a timed chore; null for a dated one. */
  dueAt: string | null;
  /** Who it's for: the stored row's, else the rotation's turn, else the chore's assignee. */
  assigneeUserId: string | null;
  status: 'open' | 'done' | 'skipped';
  /** The stored row, when the occurrence was done, skipped or reassigned. */
  row: TaskOccurrenceRow | null;
};

export type ChoreContext = {
  /** The household's IANA timezone. */
  timeZone: string;
  /** The household's week start, which sets the weeks of an "every 2 weeks" rule. */
  weekStart: WeekStart;
  /** Today in the household's timezone. */
  today: PlanDate;
};

/**
 * How far back a missed occurrence is still shown as overdue. Missed ones collapse into the
 * latest, and every rule repeats at least every 62 days (monthly on the 31st), so this only
 * drops a series that ended long ago without its last occurrence being done.
 */
const LOOKBACK_DAYS = 70;

export function choreMode(task: Pick<TaskRow, 'repeat' | 'after_done_days'>): ChoreMode | null {
  if (task.after_done_days != null) return 'after_done';
  if (parseRepeat(task.repeat)) return 'schedule';
  return null;
}

/** The chore's first due date in the household's timezone, which its rule repeats from. */
function firstDate(task: ChoreTask, timeZone: string): PlanDate | null {
  if (task.due_date) return task.due_date;
  if (task.due_at) return wallTime(Date.parse(task.due_at), timeZone).date;
  return null;
}

/** The chore's live rows, by original date. */
function rowsByDate(task: ChoreTask, rows: readonly TaskOccurrenceRow[]) {
  const byDate = new Map<PlanDate, TaskOccurrenceRow>();
  for (const row of rows) {
    if (row.task_id === task.id && !row.deleted_at) byDate.set(row.original_date, row);
  }
  return byDate;
}

const isClosed = (row: TaskOccurrenceRow | undefined | null) => !!row && (row.done || row.skipped);

/** The last done or skipped occurrence's date, or null if none. */
function lastClosedDate(byDate: Map<PlanDate, TaskOccurrenceRow>): PlanDate | null {
  let last: PlanDate | null = null;
  for (const [date, row] of byDate)
    if (isClosed(row) && (last === null || date > last)) last = date;
  return last;
}

/** A schedule chore's dates in [from, to], inclusive, through the calendar's expansion. */
function scheduleDates(
  task: ChoreTask,
  first: PlanDate,
  from: PlanDate,
  to: PlanDate,
  weekStart: WeekStart,
): PlanDate[] {
  if (to < from) return [];
  // Dates only: an all-day series, read in UTC so each date is its own day.
  return expandOccurrences(
    {
      id: task.id,
      all_day: true,
      starts_at: null,
      ends_at: null,
      start_date: first,
      end_date: first,
      repeat: task.repeat,
      taking_user_id: null,
    },
    {
      timeZone: 'UTC',
      from: toDate(from),
      to: toDate(addDays(to, 1)),
      weekStart,
    },
  ).map((occurrence) => occurrence.originalDate);
}

type DueAtOn = (date: PlanDate) => string | null;

/** A clock change is at least this far from the next one, in every timezone we serve. */
const STEADY_DAYS = 100;

/**
 * A timed chore's instants on a set of dates: the first due's wall time on each, so it stays at
 * 18:00 across daylight-saving changes. Working an offset out takes several Intl calls, so it's
 * found at the ends of the range and searched for only where it changes (NFR3-PERF-2).
 */
function dueAtsOn(task: ChoreTask, dates: readonly PlanDate[], timeZone: string): DueAtOn {
  if (!task.due_at) return () => null;
  const wall = wallTime(Date.parse(task.due_at), timeZone);
  const sorted = [...new Set(dates)].sort();
  const local = (date: PlanDate) =>
    Date.parse(`${date}T00:00:00Z`) +
    ((wall.hour * 60 + wall.minute) * 60 + wall.second) * 1000 +
    wall.ms;
  const offsets = new Map<PlanDate, number>();
  const offset = (date: PlanDate) => {
    let value = offsets.get(date);
    if (value === undefined) {
      value = local(date) - zonedInstant({ ...wall, date }, timeZone);
      offsets.set(date, value);
    }
    return value;
  };
  const fill = (lo: number, hi: number) => {
    const same =
      offset(sorted[lo]) === offset(sorted[hi]) &&
      daysBetween(sorted[lo], sorted[hi]) < STEADY_DAYS;
    if (same || hi - lo < 2) {
      for (let i = lo + 1; i < hi; i++) offsets.set(sorted[i], offset(sorted[lo]));
      if (!same) offset(sorted[hi]);
      return;
    }
    const mid = (lo + hi) >> 1;
    fill(lo, mid);
    fill(mid, hi);
  };
  if (sorted.length) fill(0, sorted.length - 1);
  return (date) => new Date(local(date) - offset(date)).toISOString();
}

/** The date an after-done chore's next occurrence falls on (FR3-CHORE-1). */
function afterDoneNext(
  task: ChoreTask,
  first: PlanDate,
  byDate: Map<PlanDate, TaskOccurrenceRow>,
  { timeZone, today }: ChoreContext,
): PlanDate {
  const last = lastClosedDate(byDate);
  if (last === null) return first;
  const row = byDate.get(last)!;
  // When it was done, or skipped; a write not yet back from the server counts as today.
  const at = row.done ? row.done_at : (row.skipped_at ?? row.updated_at);
  const closedOn = at ? wallTime(Date.parse(at), timeZone).date : today;
  const next = addDays(closedOn, task.after_done_days ?? 1);
  // Never on or before the occurrence just closed, even if it was done early.
  const after = addDays(last, 1);
  return next > after ? next : after;
}

/** The date of the chore's next open occurrence, or null once its rule has ended. */
function nextOpenDate(
  task: ChoreTask,
  byDate: Map<PlanDate, TaskOccurrenceRow>,
  ctx: ChoreContext,
): PlanDate | null {
  const mode = choreMode(task);
  const first = firstDate(task, ctx.timeZone);
  if (!mode || !first) return null;
  const resume = task.resume_on ?? null;
  if (mode === 'after_done') {
    const next = afterDoneNext(task, first, byDate, ctx);
    return resume && next < resume ? resume : next;
  }

  const last = lastClosedDate(byDate);
  let from = addDays(ctx.today, -LOOKBACK_DAYS);
  if (from < first) from = first;
  if (last !== null && last >= from) from = addDays(last, 1);
  if (resume && from < resume) from = resume;
  const horizon = addDays(from > ctx.today ? from : ctx.today, LOOKBACK_DAYS);
  const dates = scheduleDates(task, first, from, horizon, ctx.weekStart);
  // Missed ones collapse into the latest on or before today (FR3-CHORE-2).
  let open: PlanDate | null = null;
  for (const date of dates) {
    if (date <= ctx.today) open = date;
    else return open ?? date;
  }
  return open;
}

const rotationOf = (task: ChoreTask) =>
  task.rotation_user_ids && task.rotation_user_ids.length >= 2 ? task.rotation_user_ids : null;

/**
 * Whose turn the chore's next occurrence is (FR3-CHORE-4, R3-CHORE-3): the member after whoever
 * did the last done occurrence. Skips keep the turn. With no completion yet it's the chore's
 * assignee if they're in the rotation, else the first member. Without a rotation it's the
 * chore's assignee.
 */
export function nextAssignee(task: ChoreTask, rows: readonly TaskOccurrenceRow[]): string | null {
  const rotation = rotationOf(task);
  if (!rotation) return task.assignee_user_id;
  let last: TaskOccurrenceRow | null = null;
  for (const row of rowsByDate(task, rows).values()) {
    if (!row.done) continue;
    if (
      !last ||
      row.original_date > last.original_date ||
      (row.original_date === last.original_date && (row.done_at ?? '') > (last.done_at ?? ''))
    ) {
      last = row;
    }
  }
  if (!last) {
    const index = task.assignee_user_id ? rotation.indexOf(task.assignee_user_id) : -1;
    return rotation[Math.max(index, 0)];
  }
  // Whoever did it; if they're not in the rotation, whoever it was for.
  let index = last.done_by ? rotation.indexOf(last.done_by) : -1;
  if (index < 0 && last.assignee_user_id) index = rotation.indexOf(last.assignee_user_id);
  return index < 0 ? rotation[0] : rotation[(index + 1) % rotation.length];
}

/** When a row was done or skipped; one not yet back from the server counts as now. */
function closedAt(row: TaskOccurrenceRow): number {
  const at = row.done ? row.done_at : (row.skipped_at ?? row.updated_at);
  return at ? Date.parse(at) : Number.POSITIVE_INFINITY;
}

/**
 * The chore as a lapse leaves it (FR3-CHORE-6), from the server's marks:
 * - A stopped rotation becomes a plain assignee, `lapse_turn_user_id`: the turn it had at the
 *   lapse, or the first parent in the rotation for a helper's turn (decided 2026-11-29). The
 *   server works it out with this file's `nextAssignee` rule, since only it knows the roles.
 * - A paused chore is worked out as of the day it paused, so it keeps the occurrence open then,
 *   and `ended` once that's done or skipped.
 * - A resumed chore keeps that held occurrence while it's still undone (`held`), then goes on from
 *   `resume_on`; the ones missed while paused never come back (decided 2026-11-29).
 */
function underLapse(
  task: ChoreTask,
  rows: readonly TaskOccurrenceRow[],
  ctx: ChoreContext,
): { task: ChoreTask; ctx: ChoreContext; paused: boolean; ended: boolean; held: PlanDate | null } {
  const stopped: ChoreTask =
    task.lapsed_at && rotationOf(task)
      ? { ...task, rotation_user_ids: null, assignee_user_id: task.lapse_turn_user_id ?? null }
      : task;
  const plain = { task: stopped, ctx, paused: false, ended: false, held: null };
  if (!task.paused_at || (!task.paused && !task.resume_on)) return plain;
  const at = Date.parse(task.paused_at);
  const closedSince = rows.some(
    (row) => row.task_id === task.id && !row.deleted_at && isClosed(row) && closedAt(row) >= at,
  );
  const asPaused = { ...ctx, today: wallTime(at, ctx.timeZone).date };
  if (task.paused)
    return { task: stopped, ctx: asPaused, paused: true, ended: closedSince, held: null };
  if (closedSince) return plain;
  const held = nextOpenDate({ ...stopped, resume_on: null }, rowsByDate(task, rows), asPaused);
  return { ...plain, held: held !== null && held < task.resume_on! ? held : null };
}

/** Whether the chore is paused by a lapse (FR3-CHORE-6). */
export function isPaused(task: Pick<TaskRow, 'paused'>): boolean {
  return task.paused === true;
}

/** Whether a lapse stopped the chore's rotation (FR3-CHORE-6). */
export function isRotationStopped(
  task: Pick<ChoreTask, 'lapsed_at' | 'rotation_user_ids'>,
): boolean {
  return !!task.lapsed_at && (task.rotation_user_ids?.length ?? 0) >= 2;
}

function occurrence(
  task: ChoreTask,
  date: PlanDate,
  row: TaskOccurrenceRow | null,
  turn: string | null,
  dueAt: DueAtOn,
): ChoreOccurrence {
  const status = row?.done ? 'done' : row?.skipped ? 'skipped' : 'open';
  let id = row?.id;
  return {
    // Worked out when asked for, since most projected occurrences are never written.
    get id() {
      return (id ??= occurrenceId(task.id, date));
    },
    taskId: task.id,
    originalDate: date,
    dueAt: dueAt(date),
    assigneeUserId: row?.assignee_user_id ?? (status === 'done' ? (row?.done_by ?? turn) : turn),
    status,
    row,
  };
}

/** The chore's next open occurrence, the one the Tasks tab shows (FR3-CHORE-2). */
export function nextOpenOccurrence(
  chore: ChoreTask,
  rows: readonly TaskOccurrenceRow[],
  context: ChoreContext,
): ChoreOccurrence | null {
  if (!isChore(chore)) return null;
  const { task, ctx, ended, held } = underLapse(chore, rows, context);
  if (ended) return null;
  const byDate = rowsByDate(task, rows);
  const date = held ?? nextOpenDate(task, byDate, ctx);
  if (date === null) return null;
  const dueAt = dueAtsOn(task, [date], ctx.timeZone);
  return occurrence(task, date, byDate.get(date) ?? null, nextAssignee(task, rows), dueAt);
}

/**
 * The chore's occurrences in [from, to], inclusive, in date order: its done and skipped ones,
 * the next open one, and those after it as they'll come, each to the next member in a rotation
 * (NFR3-PERF-2). Missed ones before the open one aren't listed.
 */
export function expandChore(
  chore: ChoreTask,
  rows: readonly TaskOccurrenceRow[],
  range: ChoreContext & { from: PlanDate; to: PlanDate },
): ChoreOccurrence[] {
  const lapse = underLapse(chore, rows, range);
  const { task } = lapse;
  const ctx = { ...lapse.ctx, from: range.from, to: range.to };
  const mode = choreMode(task);
  const first = firstDate(task, ctx.timeZone);
  if (!mode || !first || ctx.to < ctx.from) return [];
  const byDate = rowsByDate(task, rows);
  const pending: [PlanDate, TaskOccurrenceRow | null, string | null][] = [];
  for (const [date, row] of byDate) {
    if (isClosed(row) && date >= ctx.from && date <= ctx.to) {
      pending.push([date, row, null]);
    }
  }

  // A paused chore has only the occurrence open at the lapse, until it's closed.
  const open = lapse.ended ? null : nextOpenDate(task, byDate, ctx);
  if (open !== null && (open <= ctx.to || (lapse.held !== null && lapse.held <= ctx.to))) {
    const rotation = rotationOf(task);
    const turn = nextAssignee(task, rows);
    const start = rotation && turn ? rotation.indexOf(turn) : -1;
    const turnAt = (k: number) =>
      rotation && start >= 0 ? rotation[(start + k) % rotation.length] : turn;
    const dates = lapse.paused
      ? [open]
      : mode === 'schedule'
        ? scheduleDates(task, first, open, ctx.to, ctx.weekStart)
        : Array.from(
            { length: Math.floor(daysBetween(open, ctx.to) / (task.after_done_days ?? 1)) + 1 },
            (_, k) => addDays(open, k * (task.after_done_days ?? 1)),
          );
    // A resumed chore's held occurrence comes first, then the rest from its resume day.
    const all = lapse.held ? [lapse.held, ...dates] : dates;
    all.forEach((date, k) => {
      if (date < ctx.from || date > ctx.to || isClosed(byDate.get(date))) return;
      pending.push([date, byDate.get(date) ?? null, turnAt(k)]);
    });
  }
  const dueAt = dueAtsOn(
    task,
    pending.map(([date]) => date),
    ctx.timeZone,
  );
  return pending
    .map(([date, row, turn]) => occurrence(task, date, row, turn, dueAt))
    .sort((a, b) => a.originalDate.localeCompare(b.originalDate));
}
