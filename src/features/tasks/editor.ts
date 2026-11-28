import {
  defaultRepeat,
  repeatFromRule,
  repeatRule,
  wallInstant,
  type EventDraft,
  type RepeatDraft,
} from '@/features/calendar/editor';
import { wallTime } from '@/features/calendar/repeat';
import { todayIn, type PlanDate } from '@/features/planner/week';
import type { MemberRole } from '@/features/household/invitations';

import { TASK_LIMITS, type TaskReminder, type TaskRow, type TaskSourceKind } from './tables';

/**
 * The task editor's form (S-45, FR3-TASK-2), kept on the device as a draft so it survives the
 * app being killed (NFR-A11Y-8). A repeat makes it a chore (T-03.2, FR3-CHORE-1).
 */
export type TaskDraft = {
  title: string;
  /** No due, a date, or a date and time (FR3-TASK-3). */
  due: 'none' | 'date' | 'time';
  date: PlanDate;
  /** Minutes after midnight in the household's timezone, for a timed task. */
  minutes: number;
  assigneeUserId: string | null;
  reminder: TaskReminder | null;
  notes: string;
  shared: boolean;
  /** Missing from drafts saved before chores; read them through `choreOf`. */
  repeatMode?: RepeatMode;
  /** The calendar's repeat picker, for a chore on a schedule. */
  repeat?: RepeatDraft;
  /** Every N days after it's done (1 to 90, PROPOSED). */
  afterDoneDays?: number;
  /** Members taking turns, in order (Premium, D-26); 2 or more to rotate. */
  rotation?: string[];
  /** What the task is made from (R3-LINK-1), or none for a task added on the Tasks tab. */
  source?: TaskSource | null;
  /** The title came from a source helpers can't see, such as a private event (FR3-LINK-2). */
  privateSource?: boolean;
};

/** A task's source: a kind and an ID, a link rather than a foreign key (R3-LINK-1). */
export type TaskSource = { kind: TaskSourceKind; id: string };

/**
 * A task made from another module (FR3-LINK-1, FR3-LINK-2): its title, its due day if any, and
 * its source. The caller writes the title from what the member can already see; a document's
 * is always generic (FR3-LINK-4).
 */
export type TaskPrefill = {
  title: string;
  date: PlanDate | null;
  source: TaskSource;
  /** The title comes from a source helpers can't see, so sharing the task warns first. */
  privateSource?: boolean;
};

/** A new task's draft with a source's prefills, saved in one more tap (FR3-LINK-1). */
export function prefilledDraft(draft: TaskDraft, prefill: TaskPrefill): TaskDraft {
  return {
    ...draft,
    title: prefill.title.trim().slice(0, TASK_LIMITS.titleLength),
    due: prefill.date ? 'date' : 'none',
    date: prefill.date ?? draft.date,
    reminder: null,
    source: prefill.source,
    privateSource: prefill.privateSource ?? false,
  };
}

/** Doesn't repeat, on a schedule, or N days after it's done (FR3-CHORE-1). */
export type RepeatMode = 'none' | 'schedule' | 'after_done';
export const REPEAT_MODES: readonly RepeatMode[] = ['none', 'schedule', 'after_done'];
export const AFTER_DONE_DAYS = { min: 1, max: 90, initial: 7 } as const;

/** A draft's chore fields, with the defaults a draft from before chores lacks. */
export function choreOf(draft: TaskDraft) {
  const repeat = draft.repeat ?? { ...defaultRepeat(draft.date), choice: 'weekly' as const };
  return {
    mode: draft.repeatMode ?? 'none',
    repeat,
    afterDoneDays: draft.afterDoneDays ?? AFTER_DONE_DAYS.initial,
    rotation: draft.rotation ?? [],
  };
}

/**
 * Setting a repeat: a chore needs a first due to repeat from, so one without a due gets today's
 * date (architecture section 3.6). A schedule's weekday follows the due.
 */
export function withRepeatMode(draft: TaskDraft, mode: RepeatMode): TaskDraft {
  const next = { ...draft, repeatMode: mode };
  return mode !== 'none' && draft.due === 'none' ? withDue(next, 'date') : next;
}

/** Toggles a member in the turn order, keeping the order members were picked in. */
export function toggleTurn(rotation: readonly string[], userId: string): string[] {
  return rotation.includes(userId) ? rotation.filter((id) => id !== userId) : [...rotation, userId];
}

/** The chore's columns: its rule and its rotation, if 2 or more take turns (R3-CHORE-1). */
export function choreValues(draft: TaskDraft) {
  const chore = choreOf(draft);
  const rotation = chore.mode !== 'none' && chore.rotation.length >= 2 ? chore.rotation : null;
  return {
    repeat:
      // The calendar's rule (FR2-CAL-4), which reads only the repeat and the first date.
      chore.mode === 'schedule'
        ? repeatRule({ repeat: chore.repeat, date: draft.date } as EventDraft)
        : null,
    after_done_days:
      chore.mode === 'after_done'
        ? Math.min(AFTER_DONE_DAYS.max, Math.max(AFTER_DONE_DAYS.min, chore.afterDoneDays))
        : null,
    rotation_user_ids: rotation,
  };
}

/** A new task's default time: 18:00 (PROPOSED), a common "by this evening". */
export const DEFAULT_DUE_MINUTES = 18 * 60;

/**
 * FR3-TASK-2 defaults: no due, and assigned to the member adding it if a helper, otherwise to
 * anyone. A helper's task is always shared (D-25).
 */
export function newTaskDraft(
  now: Date,
  timeZone: string,
  userId: string | null,
  isParent: boolean,
): TaskDraft {
  return {
    title: '',
    due: 'none',
    date: todayIn(timeZone, now),
    minutes: DEFAULT_DUE_MINUTES,
    assigneeUserId: isParent ? null : userId,
    reminder: null,
    notes: '',
    shared: !isParent,
  };
}

/** The reminders a due allows (FR3-NOT-1): "at the time" needs a time. */
export function remindersFor(due: TaskDraft['due']): TaskReminder[] {
  if (due === 'none') return [];
  if (due === 'date') return ['reminder.morning', 'reminder.day_before'];
  return ['reminder.at_time', 'reminder.morning', 'reminder.day_before'];
}

/** Changing the due drops a reminder it no longer allows. */
export function withDue(draft: TaskDraft, due: TaskDraft['due']): TaskDraft {
  const reminder =
    draft.reminder && remindersFor(due).includes(draft.reminder) ? draft.reminder : null;
  // A chore needs a due, so taking the due away stops the repeat.
  const stopRepeat = due === 'none' && draft.repeatMode && draft.repeatMode !== 'none';
  return { ...draft, due, reminder, ...(stopRepeat ? { repeatMode: 'none' as const } : {}) };
}

/** Only a title is required (FR3-TASK-2). */
export function canSaveTask(draft: TaskDraft): boolean {
  const title = draft.title.trim();
  return title.length > 0 && title.length <= TASK_LIMITS.titleLength;
}

/** A task's own columns, as written through the sync layer. */
export type TaskValues = {
  title: string | null;
  template_item_id: string | null;
  notes: string | null;
  due_date: string | null;
  due_at: string | null;
  assignee_user_id: string | null;
  shared: boolean;
  reminder: TaskReminder | null;
  repeat: Record<string, unknown> | null;
  after_done_days: number | null;
  rotation_user_ids: string[] | null;
  source_kind: TaskSourceKind | null;
  source_id: string | null;
  done: boolean;
  done_at: string | null;
  done_by: string | null;
  created_by: string | null;
  updated_by: string | null;
};

/** A draft as the row to write: a date alone, or an instant for a time (FR3-TASK-3, R3-TASK-1). */
export function taskValues(draft: TaskDraft, timeZone: string, userId: string | null): TaskValues {
  const notes = draft.notes.trim();
  const chore = choreValues(draft);
  return {
    title: draft.title.trim(),
    template_item_id: null,
    notes: notes ? notes.slice(0, TASK_LIMITS.notesLength) : null,
    due_date: draft.due === 'date' ? draft.date : null,
    due_at:
      draft.due === 'time' ? wallInstant(draft.date, draft.minutes, timeZone).toISOString() : null,
    // A rotation starts with the first member's turn (FR3-CHORE-4).
    assignee_user_id: chore.rotation_user_ids?.[0] ?? draft.assigneeUserId,
    shared: draft.shared,
    reminder: withDue(draft, draft.due).reminder,
    ...chore,
    source_kind: draft.source?.kind ?? null,
    source_id: draft.source?.id ?? null,
    done: false,
    done_at: null,
    done_by: null,
    // The server sets these; the device mirrors them so the row reads right before it syncs.
    created_by: userId,
    updated_by: userId,
  };
}

export type AssigneeRole = 'none' | 'self' | 'parent' | 'helper';

/** `task_created`'s and `task_assigned`'s `assignee_role`: a fixed value, never a name. */
export function assigneeRole(
  assigneeUserId: string | null,
  userId: string | null,
  roleOf: (userId: string) => MemberRole | undefined,
): AssigneeRole {
  if (!assigneeUserId) return 'none';
  if (assigneeUserId === userId) return 'self';
  return roleOf(assigneeUserId) === 'parent' ? 'parent' : 'helper';
}

/**
 * A saved task as the editor's draft (S-45 from S-46). For a chore's "this and future ones"
 * (FR3-CHORE-5) the due starts from `from`, its next open occurrence, so the changed rule runs
 * from there and the done and skipped occurrences before it stay as they were. `title` is what
 * the row shows, so an unedited checklist item's text can be edited (FR3-CHK-5).
 */
export function draftFromTask(
  task: TaskRow,
  title: string,
  timeZone: string,
  from: PlanDate | null,
): TaskDraft {
  const wall = task.due_at ? wallTime(Date.parse(task.due_at), timeZone) : null;
  const date = from ?? task.due_date ?? wall?.date ?? todayIn(timeZone);
  const repeat = repeatFromRule(task.repeat, date);
  return {
    title,
    due: task.due_at ? 'time' : task.due_date ? 'date' : 'none',
    date,
    minutes: wall ? wall.hour * 60 + wall.minute : DEFAULT_DUE_MINUTES,
    assigneeUserId: task.assignee_user_id,
    reminder: task.reminder,
    notes: task.notes ?? '',
    shared: task.shared,
    repeatMode: task.after_done_days != null ? 'after_done' : task.repeat ? 'schedule' : 'none',
    repeat: repeat.choice === 'none' ? { ...repeat, choice: 'weekly' } : repeat,
    afterDoneDays: task.after_done_days ?? AFTER_DONE_DAYS.initial,
    rotation: task.rotation_user_ids ?? [],
  };
}

/**
 * The columns an edit writes. What the server stamps, the completion and the source stay as
 * they are, and an unedited checklist item keeps its ID rather than its text (R3-TASK-2).
 */
export function editValues(task: TaskRow, draft: TaskDraft, shownTitle: string, timeZone: string) {
  const values = taskValues(draft, timeZone, null);
  return {
    title: task.title === null && values.title === shownTitle.trim() ? null : values.title,
    notes: values.notes,
    due_date: values.due_date,
    due_at: values.due_at,
    assignee_user_id: values.assignee_user_id,
    shared: values.shared,
    reminder: values.reminder,
    repeat: values.repeat,
    after_done_days: values.after_done_days,
    rotation_user_ids: values.rotation_user_ids,
  };
}
