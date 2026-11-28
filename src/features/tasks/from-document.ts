import { addDays, type PlanDate } from '@/features/planner/week';

import type { TaskPrefill } from './editor';

/** A task to renew a document is due this many days before it expires (FR3-LINK-2, PROPOSED). */
export const RENEW_DAYS_BEFORE = 30;

/**
 * "Make a task" from a document (FR3-LINK-2, FR3-LINK-4). It takes only the document's ID and
 * expiry, never its title or category: tasks sit outside the vault lock (SR2-L4), so the title
 * is a generic renew message from the locale files, and opening the source goes through the
 * vault lock.
 */
export function documentTaskPrefill(
  document: { id: string; expires_on: PlanDate | null },
  genericTitle: string,
): TaskPrefill {
  return {
    title: genericTitle,
    date: document.expires_on ? addDays(document.expires_on, -RENEW_DAYS_BEFORE) : null,
    source: { kind: 'source.document', id: document.id },
  };
}
