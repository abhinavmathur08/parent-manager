import type { DueMonth } from '@/features/people/codes';
import { addDays, type PlanDate } from '@/features/planner/week';

import type { StarterItem, StarterTemplate } from './templates';

/**
 * Starting a starter checklist (K-02.1, FR3-CHK-3, FR3-CHK-4), pure so it's tested on its own.
 *
 * Suggested due dates are offsets from an anchor: the first day of the due month when expecting
 * (the only date stored, D-6), or the day the checklist starts for a baby (no birth date is
 * stored). Items flagged for health review never get a date (FR3-CHK-8), whatever the data says.
 */

/** The day a template's offsets count from, or null when an expecting household has no due month. */
export function checklistAnchor(
  template: Pick<StarterTemplate, 'stage'>,
  options: { today: PlanDate; dueMonth: DueMonth | null },
): PlanDate | null {
  if (template.stage !== 'expecting') return options.today;
  return options.dueMonth ? `${options.dueMonth}-01` : null;
}

/**
 * An item's suggested due date. Null is Anytime: no offset, a health item, or no anchor.
 * PROPOSED reading: a date already past when the checklist starts becomes today, so starting
 * late gives a list to work through rather than a wall of overdue tasks.
 */
export function suggestedDue(
  item: Pick<StarterItem, 'dueOffsetDays' | 'review'>,
  anchor: PlanDate | null,
  today: PlanDate,
): PlanDate | null {
  if (anchor === null || item.dueOffsetDays === null) return null;
  if (item.review?.includes('health')) return null;
  const due = addDays(anchor, item.dueOffsetDays);
  return due < today ? today : due;
}

/** A task's columns for a kept item: unassigned, unshared, titled by its ID (R3-TASK-2). */
export type ChecklistTaskValues = {
  title: null;
  template_item_id: string;
  due_date: PlanDate | null;
  assignee_user_id: null;
  shared: false;
  source_kind: 'source.checklist';
  source_id: string;
};

export type ChecklistStart = {
  checklist: { template_id: string; anchor_date: PlanDate };
  tasks: ChecklistTaskValues[];
  itemsCount: number;
  removedCount: number;
};

/**
 * What starting writes: the checklist row and one task per kept item, in the template's order.
 * `removed` holds the item IDs the parent unticked in the preview.
 */
export function startChecklist(
  template: StarterTemplate,
  options: {
    checklistId: string;
    removed: ReadonlySet<string>;
    today: PlanDate;
    dueMonth: DueMonth | null;
  },
): ChecklistStart {
  const anchor = checklistAnchor(template, options);
  const kept = template.items.filter((item) => !options.removed.has(item.id));
  return {
    // An expecting household with no due month still stores a date; every item is Anytime.
    checklist: { template_id: template.id, anchor_date: anchor ?? options.today },
    tasks: kept.map((item) => ({
      title: null,
      template_item_id: item.id,
      due_date: suggestedDue(item, anchor, options.today),
      assignee_user_id: null,
      shared: false,
      source_kind: 'source.checklist',
      source_id: options.checklistId,
    })),
    itemsCount: kept.length,
    removedCount: template.items.length - kept.length,
  };
}
