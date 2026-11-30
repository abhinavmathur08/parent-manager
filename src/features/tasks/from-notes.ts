import { addDays, type PlanDate } from '@/features/planner/week';

import { TASK_LIMITS } from './tables';

/**
 * An event's notes to make tasks from, and the day the event falls on. `privateSource` is set
 * when helpers can't see the event (FR3-LINK-2, SR3-L1).
 */
export type NotesInput = {
  eventId: string;
  notes: string;
  eventDay: PlanDate;
  privateSource?: boolean;
};

/** The most lines S-50 offers from one event's notes (PROPOSED). */
export const MAX_NOTE_LINES = 30;

/**
 * An event's preparation notes as task titles (FR3-LINK-3): each non-empty line, trimmed and
 * kept within a title's length. Nothing is parsed beyond splitting lines.
 */
export function noteLines(notes: string | null | undefined): string[] {
  if (!notes) return [];
  return notes
    .split(/\r?\n/)
    .map((line) => line.trim().slice(0, TASK_LIMITS.titleLength))
    .filter((line) => line.length > 0)
    .slice(0, MAX_NOTE_LINES);
}

/** A task made from an event is due the day before it (FR3-LINK-2, FR3-LINK-3). */
export function prepDate(eventDay: PlanDate): PlanDate {
  return addDays(eventDay, -1);
}
