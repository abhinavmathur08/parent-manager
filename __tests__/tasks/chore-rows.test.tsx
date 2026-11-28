import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { occurrenceId } from '@/features/tasks/tables';
import { TasksScreen } from '@/features/tasks/tasks-screen';

let mockRows: Record<string, unknown[]> = {};
const mockInsert = jest.fn(async (..._args: unknown[]) => undefined);
const mockUpdate = jest.fn(async (..._args: unknown[]) => undefined);
const mockRemove = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/sync', () => ({
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
  useSyncWriter: () => ({ insert: mockInsert, update: mockUpdate, remove: mockRemove }),
}));
jest.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}));
jest.mock('@/hooks/use-online', () => ({ useOnline: () => true }));
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('@/features/household/members', () => ({
  fetchMembers: async () => [
    { userId: 'me', role: 'parent', displayName: 'Alex' },
    { userId: 'sam', role: 'parent', displayName: 'Sam' },
  ],
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
// A daily chore from Tuesday, taking turns: me, then Sam (D-26).
const chore = {
  id: 'bins',
  household_id: 'hh',
  version: 1,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: null,
  deleted_at: null,
  title: 'Take out the bins',
  template_item_id: null,
  notes: null,
  due_date: '2026-11-17',
  due_at: null,
  assignee_user_id: null,
  shared: false,
  reminder: null,
  repeat: { freq: 'daily' },
  after_done_days: null,
  rotation_user_ids: ['me', 'sam'],
  source_kind: null,
  source_id: null,
  done: false,
  done_at: null,
  done_by: null,
  created_by: 'me',
  updated_by: 'me',
};
const today = occurrenceId('bins', '2026-11-18');
const show = () =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <TasksScreen
        household={{ id: 'hh', locale: 'en-US', timezone: 'America/New_York', weekStart: 7 }}
        userId="me"
        isParent
        isPremium
      />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  // Wednesday 2026-11-18, noon in New York.
  jest.useFakeTimers({ now: new Date('2026-11-18T17:00:00Z'), advanceTimers: true });
  mockRows = { tasks: [chore] };
  mockTrack.mockClear();
  mockInsert.mockClear();
  mockUpdate.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('chores in the Tasks tab (FR3-CHORE-2 to FR3-CHORE-4, FR3-TASK-8)', () => {
  it('shows only the next open occurrence, for whoever’s turn it is', async () => {
    await show();
    // Yesterday's missed one collapses into today's.
    expect(screen.queryByTestId('tasks-overdue')).toBeNull();
    expect(await screen.findByTestId('tasks-today-0')).toHaveTextContent(/For you/);
  });

  it('completes the occurrence, keeping its turn, with undo', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('tasks-today-0-check'));
    expect(mockInsert).toHaveBeenCalledWith('task_occurrences', today, {
      task_id: 'bins',
      original_date: '2026-11-18',
      assignee_user_id: 'me',
      skipped: false,
      done: true,
    });
    expect(mockUpdate).not.toHaveBeenCalledWith('tasks', 'bins', expect.anything());
    expect(mockTrack).toHaveBeenCalledWith('task_completed', {
      source: 'manual',
      was_overdue: false,
      by_assignee: true,
      recurring: true,
    });
    await fireEvent.press(screen.getByText('Undo'));
    expect(mockUpdate).toHaveBeenLastCalledWith('task_occurrences', today, { done: false });
  });

  it("brings up the next one, on the other parent's turn", async () => {
    mockRows.task_occurrences = [
      {
        id: today,
        household_id: 'hh',
        version: 1,
        created_at: null,
        updated_at: null,
        deleted_at: null,
        task_id: 'bins',
        original_date: '2026-11-18',
        assignee_user_id: 'me',
        skipped: false,
        skipped_at: null,
        skipped_by: null,
        done: true,
        done_at: '2026-11-18T17:00:00Z',
        done_by: 'me',
      },
    ];
    await show();
    expect(screen.queryByTestId('tasks-today')).toBeNull();
    expect(await screen.findByTestId('tasks-upcoming-0-0')).toHaveTextContent(/For Sam/);
  });

  it('reassigns only this occurrence from the chip', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('tasks-today-0-assign'));
    await fireEvent.press(await screen.findByTestId('task-assign-0'));
    expect(mockInsert).toHaveBeenCalledWith(
      'task_occurrences',
      today,
      expect.objectContaining({ assignee_user_id: 'sam', done: false }),
    );
    expect(mockUpdate).not.toHaveBeenCalledWith('tasks', 'bins', expect.anything());
  });

  it('asks before a delete: "this occurrence" skips it, with undo', async () => {
    await show();
    const row = screen.getByTestId('tasks-today-0');
    await act(async () =>
      row.props.onAccessibilityAction({ nativeEvent: { actionName: 'delete' } }),
    );
    await fireEvent.press(await screen.findByTestId('task-scope-one'));
    expect(mockInsert).toHaveBeenCalledWith(
      'task_occurrences',
      today,
      expect.objectContaining({ skipped: true, assignee_user_id: 'me' }),
    );
    expect(mockTrack).toHaveBeenCalledWith('task_deleted', { recurring: true, scope: 'one' });
    expect(mockRemove).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Undo'));
    expect(mockUpdate).toHaveBeenLastCalledWith('task_occurrences', today, { skipped: false });
  });
});
