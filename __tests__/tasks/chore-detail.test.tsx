import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { TaskDetailScreen } from '@/features/tasks/task-detail-screen';
import { occurrenceId } from '@/features/tasks/tables';

let mockRows: Record<string, unknown[]> = {};
const mockInsert = jest.fn(async (..._args: unknown[]) => undefined);
const mockUpdate = jest.fn(async (..._args: unknown[]) => undefined);
const mockRemove = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/sync', () => ({
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
  useSyncWriter: () => ({ insert: mockInsert, update: mockUpdate, remove: mockRemove }),
}));
jest.mock('@/features/household/members', () => ({
  fetchMembers: async () => [
    { userId: 'me', role: 'parent', displayName: 'Alex' },
    { userId: 'sam', role: 'parent', displayName: 'Sam' },
  ],
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));
const mockOpenPremium = jest.fn();
jest.mock('@/features/subscription/premium-sheet', () => ({
  usePremiumSheet: () => ({ openPremiumSheet: mockOpenPremium }),
}));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const task = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  household_id: 'hh',
  version: 3,
  created_at: '2026-11-16T15:00:00Z',
  updated_at: '2026-11-17T15:00:00Z',
  deleted_at: null,
  title: 'Renew the passport',
  template_item_id: null,
  notes: 'Photos first',
  due_date: '2026-11-20',
  due_at: null,
  assignee_user_id: 'sam',
  shared: false,
  reminder: 'reminder.morning',
  repeat: null,
  after_done_days: null,
  rotation_user_ids: null,
  source_kind: 'source.event',
  source_id: 'e1',
  done: false,
  done_at: null,
  done_by: null,
  created_by: 'me',
  updated_by: 'sam',
  ...over,
});

const occurrence = (date: string, over: Record<string, unknown> = {}) => ({
  id: occurrenceId('t1', date),
  household_id: 'hh',
  version: 1,
  created_at: null,
  updated_at: null,
  deleted_at: null,
  task_id: 't1',
  original_date: date,
  assignee_user_id: null,
  skipped: false,
  skipped_at: null,
  skipped_by: null,
  done: false,
  done_at: null,
  done_by: null,
  ...over,
});
// Mondays and Thursdays from 2 November, taking turns: me, then Sam.
const chore = task({
  due_date: '2026-11-02',
  repeat: { freq: 'weekly', weekdays: [4, 1] },
  assignee_user_id: null,
  rotation_user_ids: ['me', 'sam'],
  source_kind: null,
  source_id: null,
});

const onBack = jest.fn();
const show = () =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <TaskDetailScreen
        taskId="t1"
        household={{ id: 'hh', locale: 'en-US', timeZone: 'America/New_York', weekStart: 7 }}
        userId="me"
        isParent
        isPremium
        onBack={onBack}
      />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  // Wednesday 2026-11-18, noon in New York.
  jest.useFakeTimers({ now: new Date('2026-11-18T17:00:00Z'), advanceTimers: true });
  mockRows = {
    tasks: [chore],
    task_occurrences: [
      occurrence('2026-11-12', { done: true, done_by: 'me', done_at: '2026-11-12T20:00:00Z' }),
      occurrence('2026-11-16', { skipped: true, skipped_by: 'sam', assignee_user_id: 'sam' }),
    ],
  };
  mockInsert.mockClear();
  mockUpdate.mockClear();
  mockRemove.mockClear();
  mockTrack.mockClear();
  onBack.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('a chore on S-46 (FR3-CHORE-1, FR3-CHORE-3, FR3-CHORE-4, FR3-TASK-8)', () => {
  it('shows the next occurrence, the rule, the turns and its history', async () => {
    await show();
    // Sam skipped Monday, so the turn stays with Sam.
    expect(screen.getByTestId('task-detail-due')).toHaveTextContent(/Tomorrow/);
    expect(await screen.findByTestId('task-detail-assignee')).toHaveTextContent(/Sam/);
    expect(screen.getByTestId('task-detail-repeat')).toHaveTextContent(/Every week on Mon and Thu/);
    expect(screen.getByTestId('task-detail-rotation')).toHaveTextContent(/You and Sam/);
    expect(screen.getByTestId('task-detail-occurrence-0')).toHaveTextContent(
      'Nov 16: skipped by Sam',
    );
    expect(screen.getByTestId('task-detail-occurrence-1')).toHaveTextContent('Nov 12: done by You');
  });

  it('completes and skips only this occurrence, each with undo', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('task-detail-toggle'));
    expect(mockInsert).toHaveBeenCalledWith('task_occurrences', occurrenceId('t1', '2026-11-19'), {
      task_id: 't1',
      original_date: '2026-11-19',
      assignee_user_id: 'sam',
      skipped: false,
      done: true,
    });
    await fireEvent.press(screen.getByTestId('task-detail-skip'));
    expect(mockInsert).toHaveBeenLastCalledWith(
      'task_occurrences',
      occurrenceId('t1', '2026-11-19'),
      expect.objectContaining({ skipped: true }),
    );
    await fireEvent.press(screen.getByText('Undo'));
    expect(mockUpdate).toHaveBeenLastCalledWith(
      'task_occurrences',
      occurrenceId('t1', '2026-11-19'),
      { skipped: false },
    );
    expect(mockUpdate).not.toHaveBeenCalledWith('tasks', 't1', expect.anything());
  });

  it('reassigns only this occurrence', async () => {
    await show();
    await fireEvent.press(await screen.findByTestId('task-detail-assignee'));
    await fireEvent.press(await screen.findByTestId('task-assign-me'));
    expect(mockInsert).toHaveBeenCalledWith(
      'task_occurrences',
      occurrenceId('t1', '2026-11-19'),
      expect.objectContaining({ assignee_user_id: 'me', done: false }),
    );
  });

  it('asks before a delete: the whole chore goes, after the undo bar', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('task-detail-delete'));
    await fireEvent.press(await screen.findByTestId('task-scope-all'));
    expect(onBack).toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalledWith('tasks', 't1');
  });

  it('says when the rule has ended', async () => {
    mockRows.tasks = [task({ ...chore, repeat: { freq: 'weekly', weekdays: [4], count: 2 } })];
    await show();
    expect(screen.getByTestId('task-detail-due')).toHaveTextContent(/No more to do/);
    expect(screen.queryByTestId('task-detail-toggle')).toBeNull();
    expect(screen.queryByTestId('task-detail-skip')).toBeNull();
  });

  it('describes an after-done chore', async () => {
    mockRows.tasks = [task({ ...chore, repeat: null, after_done_days: 3 })];
    await show();
    expect(screen.getByTestId('task-detail-repeat')).toHaveTextContent(/3 days after it's done/);
  });

  it('edits this and future ones from the next occurrence, leaving the history', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('task-detail-edit'));
    await fireEvent.press(await screen.findByTestId('task-scope-all'));
    expect(await screen.findByText('Change this and future ones')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('task-repeat-rule-daily'));
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    expect(mockUpdate).toHaveBeenCalledWith(
      'tasks',
      't1',
      expect.objectContaining({ due_date: '2026-11-19', repeat: { freq: 'daily' } }),
    );
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalledWith(
      'task_occurrences',
      expect.anything(),
      expect.anything(),
    );
  });

  it('edits just this one by choosing who does it', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('task-detail-edit'));
    await fireEvent.press(await screen.findByTestId('task-scope-one'));
    await fireEvent.press(await screen.findByTestId('task-assign-me'));
    expect(mockInsert).toHaveBeenCalledWith(
      'task_occurrences',
      occurrenceId('t1', '2026-11-19'),
      expect.objectContaining({ assignee_user_id: 'me' }),
    );
  });
});

describe('a chore after a lapse (FR3-CHORE-6)', () => {
  it('keeps the turn it had, and offers Premium to restart turns', async () => {
    mockRows.tasks = [
      { ...chore, lapsed_at: '2026-11-17T15:00:00Z', lapse_turn_user_id: 'sam', paused: false },
    ];
    const view = await show();
    // The server stopped turns on Sam's; it stays Sam's.
    expect(screen.getByTestId('task-detail-assignee')).toHaveTextContent(/Sam/);
    expect(screen.getByTestId('task-detail-lapse')).toHaveTextContent(/Turns are paused on Free/);
    await fireEvent.press(screen.getByTestId('task-detail-lapse-premium'));
    expect(mockOpenPremium).toHaveBeenCalledWith('chore_rotation');
    await view.unmount();
  });

  it('says a paused chore keeps its open one, and offers Premium for the rest', async () => {
    mockRows.tasks = [
      {
        ...chore,
        lapsed_at: '2026-11-17T15:00:00Z',
        lapse_turn_user_id: 'sam',
        paused: true,
        paused_at: '2026-11-17T15:00:00Z',
      },
    ];
    mockRows.task_occurrences = [
      occurrence('2026-11-16', { skipped: true, skipped_at: '2026-11-16T20:00:00Z' }),
    ];
    const view = await show();
    expect(screen.getByTestId('task-detail-lapse')).toHaveTextContent(/Paused while/);
    // Thursday's was open at the lapse, so it stays.
    expect(screen.getByTestId('task-detail-due')).toHaveTextContent(/tomorrow/i);
    await fireEvent.press(screen.getByTestId('task-detail-lapse-premium'));
    expect(mockOpenPremium).toHaveBeenCalledWith('recurring_chore');
    await view.unmount();
  });
});
