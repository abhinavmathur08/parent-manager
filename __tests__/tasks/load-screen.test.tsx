import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { LoadScreen } from '@/features/tasks/load-screen';

import { NOW } from '../../test-utils/tasks/load-fixture';

jest.mock('@/lib/sync', () => {
  const fixture = jest.requireActual('../../test-utils/tasks/load-fixture');
  return {
    useSyncedRows: (table: string) => ({
      rows: table === 'tasks' ? fixture.TASKS : fixture.OCCURRENCES,
      loading: false,
    }),
  };
});
jest.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}));
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('@/features/household/members', () => ({
  fetchMembers: async () => [
    { userId: 'me', role: 'parent', displayName: 'Alex' },
    { userId: 'sam', role: 'parent', displayName: 'Sam' },
    { userId: 'nanny', role: 'caregiver', displayName: 'Jo' },
  ],
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const onPremium = jest.fn();
const show = (isPremium: boolean) =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <LoadScreen
        household={{ id: 'hh', locale: 'en-US', timezone: 'America/New_York', weekStart: 7 }}
        userId="me"
        isPremium={isPremium}
        onBack={() => undefined}
        onPremium={onPremium}
      />
    </SafeAreaProvider>,
  );

/** Everything the screen says, as text and to screen readers. */
type Node = { props?: Record<string, unknown>; children?: (Node | string)[] | null };
function words(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(words);
  const { props, children } = node as Node;
  const label = typeof props?.accessibilityLabel === 'string' ? [props.accessibilityLabel] : [];
  return [...label, ...(children ?? []).flatMap(words)];
}
const said = () => words(screen.toJSON()).join(' ').toLowerCase();

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, advanceTimers: true });
  mockTrack.mockClear();
  onPremium.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('S-49 (FR3-LOAD-1 to FR3-LOAD-3, NFR3-A11Y-2)', () => {
  it('shows each parent’s counts as text, in the household’s order, and the unassigned', async () => {
    await show(false);
    expect(await screen.findByTestId('load-member-1')).toHaveTextContent(/Sam/);
    expect(screen.getByTestId('load-member-0')).toHaveTextContent(/You/);
    expect(screen.getByTestId('load-member-0-open')).toHaveTextContent(/Open.*2/);
    expect(screen.getByTestId('load-member-0-overdue')).toHaveTextContent(/Overdue.*1/);
    expect(screen.getByTestId('load-member-1-this-week')).toHaveTextContent(/Done this week.*1/);
    expect(screen.getByTestId('load-unassigned')).toHaveTextContent(/2/);
    // A caregiver counts on Premium only.
    expect(screen.queryByTestId('load-member-2')).toBeNull();
    expect(mockTrack).toHaveBeenCalledWith('load_view_viewed', { range: 'week' });
  });

  it('never ranks, scores, awards or calls anyone behind (D-28)', async () => {
    await show(true);
    await screen.findByTestId('load-member-2');
    const banned = /rank|score|points|streak|badge|behind|ahead|winner|leader|best|worst|award|%/;
    expect(said()).not.toMatch(banned);
    await fireEvent.press(screen.getByText('Over time'));
    await screen.findByTestId('load-trend-0');
    expect(said()).not.toMatch(banned);
  });

  it('shows 12 weeks of trends on Premium, with the chores each did most', async () => {
    await show(true);
    await fireEvent.press(screen.getByText('Over time'));
    expect(await screen.findByTestId('load-trend-0-week-11')).toHaveTextContent(
      /Week of Nov 15.*1/,
    );
    expect(screen.getByTestId('load-trend-0-chores')).toHaveTextContent(/bins \(1 time\)/);
    expect(mockTrack).toHaveBeenCalledWith('load_view_viewed', { range: 'trends' });
  });

  it('offers trends through Premium on Free (task_insights)', async () => {
    await show(false);
    await fireEvent.press(screen.getByText('Over time'));
    expect(screen.queryByTestId('load-trend-0')).toBeNull();
    await fireEvent.press(screen.getByTestId('load-see-trends'));
    expect(onPremium).toHaveBeenCalledWith('task_insights');
  });
});
