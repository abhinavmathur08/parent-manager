import { useCallback } from 'react';

import { usePremiumSheet } from '@/features/subscription/premium-sheet';

/**
 * The one place a free household's saved-template action opens the Premium sheet (FR3-CHK-7,
 * D-24), with the `task_template` trigger, led by saved task templates (FR3-PAY-1).
 */
export function useTaskTemplatePremium(): () => void {
  const { openPremiumSheet } = usePremiumSheet();
  return useCallback(
    () => openPremiumSheet('task_template', { afterSheet: true }),
    [openPremiumSheet],
  );
}
