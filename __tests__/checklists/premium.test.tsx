import { renderHook } from '@testing-library/react-native';

import { useTaskTemplatePremium } from '@/features/checklists/premium';

const mockOpenPremium = jest.fn();
jest.mock('@/features/subscription/premium-sheet', () => ({
  usePremiumSheet: () => ({ openPremiumSheet: mockOpenPremium }),
}));

describe('saved templates on Free (FR3-CHK-7, FR3-PAY-1)', () => {
  it('opens the Premium sheet led by saved task templates', async () => {
    const { result } = await renderHook(() => useTaskTemplatePremium());
    result.current();
    expect(mockOpenPremium).toHaveBeenCalledWith('task_template', { afterSheet: true });
  });
});
