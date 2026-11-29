import { useAuth } from '@/features/auth/session';
import { householdTimeZone } from '@/features/calendar/agenda';
import type { Membership } from '@/features/household/membership';

import { useTaskEditor } from './use-task-editor';

/** Tasks made from other modules keep their own draft, apart from the Tasks tab's. */
export const SOURCE_TASK_DRAFT_KEY = 'tasks:task:from-source';

/**
 * "Make a task" from plan entry detail, grocery item detail, event detail and the document
 * viewer (FR3-LINK-1): the task editor (S-45) opened prefilled and linked to its source, so
 * saving is one more tap. Routes mount it and pass `open` to their screens.
 */
export function useMakeTask(membership: Membership) {
  const auth = useAuth();
  return useTaskEditor({
    householdId: membership.householdId,
    locale: membership.locale,
    timeZone: householdTimeZone(membership.timezone),
    userId: auth.status === 'signedIn' ? auth.session.user.id : null,
    isParent: membership.role === 'parent',
    draftKey: SOURCE_TASK_DRAFT_KEY,
  });
}
