import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AgendaScreen } from '@/features/calendar/agenda-screen';
import { buildTaskView, openCountsByDate } from '@/features/tasks/view';
import type { TaskRow } from '@/features/tasks/tables';

let mockRows: Record<string, unknown[]> = {};
jest.mock('@/lib/sync', () => ({
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
}));
jest.mock('@/hooks/use-online', () => ({ useOnline: () => true }));
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('@/features/household/members', () => ({ fetchMembers: async () => [] }));
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }));

const fs = jest.requireActual<{
  readFileSync(path: string, encoding: 'utf8'): string;
  readdirSync(path: string): string[];
}>('fs');

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const task = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
  id,
  household_id: 'hh',
  version: 1,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: null,
  deleted_at: null,
  title: id,
  template_item_id: null,
  notes: null,
  due_date: null,
  due_at: null,
  assignee_user_id: null,
  shared: false,
  reminder: null,
  repeat: null,
  after_done_days: null,
  rotation_user_ids: null,
  source_kind: null,
  source_id: null,
  done: false,
  done_at: null,
  done_by: null,
  created_by: null,
  updated_by: null,
  lapsed_at: null,
  lapse_turn_user_id: null,
  paused: false,
  paused_at: null,
  resume_on: null,
  ...over,
});

const mockOpenTasks = jest.fn();
const show = () =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <AgendaScreen
        household={{ id: 'hh', locale: 'en-US', weekStart: 7, timezone: 'America/New_York' }}
        userId="u1"
        onOpenTasks={mockOpenTasks}
      />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-11-18T12:00:00Z'), advanceTimers: true });
  mockRows = {};
  mockOpenTasks.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('tasks on the calendar (FR3-LINK-7)', () => {
  it("counts open tasks by their due day in the household's timezone", () => {
    const counts = openCountsByDate(
      buildTaskView(
        [
          task('a', { due_date: '2026-11-18' }),
          // 01:30 UTC on the 19th is still the 18th in New York.
          task('b', { due_at: '2026-11-19T01:30:00Z' }),
          task('c', { due_date: '2026-11-18', done: true }),
          task('d', { due_date: '2026-11-18', deleted_at: '2026-11-17T00:00:00Z' }),
          task('e'),
          task('f', { due_date: '2026-11-20' }),
        ],
        {
          filter: { kind: 'everyone' },
          userId: null,
          timeZone: 'America/New_York',
          now: new Date('2026-11-18T12:00:00Z'),
          upcomingDays: 0,
        },
      ),
    );
    expect([...counts]).toEqual([
      ['2026-11-18', 2],
      ['2026-11-20', 1],
    ]);
  });

  it("shows a day's count only, never a title, and opens the Tasks tab on that day", async () => {
    // A helper's local copy holds only the tasks they can see (R3-ACC-1), so this is their count.
    mockRows.tasks = [
      task('Book the car service', { due_date: '2026-11-18' }),
      task('Call the nursery', { due_date: '2026-11-18' }),
    ];
    await show();
    expect(screen.queryByTestId('calendar-empty')).toBeNull();
    const row = screen.getByTestId('calendar-tasks-2026-11-18');
    expect(row).toHaveTextContent('2 tasks due');
    expect(row).not.toHaveTextContent(/car service|nursery/);
    expect(row.props.accessibilityLabel).toBe('2 tasks due on Wednesday, November 18');
    expect(screen.queryByTestId('calendar-tasks-2026-11-19')).toBeNull();
    await fireEvent.press(row);
    expect(mockOpenTasks).toHaveBeenCalledWith('2026-11-18');
  });

  it('never copies tasks into device calendars', () => {
    // The device copy is built from events and the plan only (FR2-DEV): nothing in it reads tasks.
    const dir = `${process.cwd()}/src/features/calendar/device`;
    for (const file of fs.readdirSync(dir)) {
      expect(fs.readFileSync(`${dir}/${file}`, 'utf8')).not.toMatch(
        /features\/tasks|['"]tasks['"]/,
      );
    }
  });
});
