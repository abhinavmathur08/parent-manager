import { addDays, type PlanDate } from '@/features/planner/week';

import type { TaskPrefill } from './editor';

/** A task to renew a document is due this many days before it expires (FR3-LINK-2, PROPOSED). */
export const RENEW_DAYS_BEFORE = 30;

/**
 * "Make a task" from a document (FR3-LINK-2, FR3-LINK-4). It takes only the document's ID and
 * expiry, never its title or category: tasks sit outside the vault lock (SR2-L4), so the title
 * is a generic renew message from the locale files, and opening the source goes through the
 * vault lock. Due 30 days before the expiry, or today if that has passed (decided 2026-11-28).
 */
export function documentTaskPrefill(
  document: { id: string; expires_on: PlanDate | null },
  genericTitle: string,
  today: PlanDate,
): TaskPrefill {
  const renewBy = document.expires_on ? addDays(document.expires_on, -RENEW_DAYS_BEFORE) : null;
  return {
    title: genericTitle,
    date: renewBy && renewBy < today ? today : renewBy,
    source: { kind: 'source.document', id: document.id },
  };
}
