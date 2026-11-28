import { useCallback } from 'react';

import { usePremiumSheet } from '@/features/subscription/premium-sheet';

/**
 * The one place a free household's saved-template action opens the Premium sheet (FR3-CHK-7,
 * D-24). The sheet's `task_template` trigger and its benefit come with M-05 (FR3-PAY-1); until
 * then it opens the general Premium sheet. M-05 changes only the trigger here.
 */
export function useTaskTemplatePremium(): () => void {
  const { openPremiumSheet } = usePremiumSheet();
  return useCallback(
    () => openPremiumSheet('premium_section', { afterSheet: true }),
    [openPremiumSheet],
  );
}
