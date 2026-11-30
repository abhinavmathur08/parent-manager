import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { Membership } from '@/features/household/membership';
import { MAX_NOTE_LINES, noteLines, prepDate } from '@/features/tasks/from-notes';
import { useTasksFromNotes } from '@/features/tasks/use-tasks-from-notes';

let mockId = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockId}` }));
const mockInsert = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/sync', () => ({
  useSyncWriter: () => ({ insert: mockInsert }),
}));
jest.mock('@/features/auth/session', () => ({
  useAuth: () => ({ status: 'signedIn', session: { user: { id: 'me' } } }),
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function Harness({ role, privateSource }: { role: Membership['role']; privateSource?: boolean }) {
  const fromNotes = useTasksFromNotes({
    householdId: 'hh',
    locale: 'en-US',
    timezone: 'America/New_York',
    role,
  } as Membership);
  return (
    <>
      <Pressable
        onPress={() =>
          fromNotes.open({
            eventId: 'e1',
            notes: 'bring the red book\n\n  list questions  \nask about sleep',
            eventDay: '2026-11-24',
            privateSource,
          })
        }
        testID="open"
      >
        <Text>open</Text>
      </Pressable>
      {fromNotes.sheet}
    </>
  );
}

beforeEach(() => {
  mockInsert.mockClear();
  mockTrack.mockClear();
});

describe('S-50 tasks from preparation notes (FR3-LINK-3)', () => {
  it('splits notes into non-empty lines and nothing more', () => {
    expect(noteLines('bring the red book\r\n\n  list questions  ')).toEqual([
      'bring the red book',
      'list questions',
    ]);
    expect(noteLines(null)).toEqual([]);
    expect(noteLines('a\n'.repeat(MAX_NOTE_LINES + 5))).toHaveLength(MAX_NOTE_LINES);
    expect(prepDate('2026-12-01')).toBe('2026-11-30');
  });

  it('makes a task from each kept line, due the day before and linked to the event', async () => {
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Harness role="parent" />
      </SafeAreaProvider>,
    );
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.getByTestId('tasks-from-notes-line-0')).toHaveTextContent(/bring the red book/);
    expect(screen.getByTestId('tasks-from-notes-line-1')).toHaveTextContent(/list questions/);
    await fireEvent.press(screen.getByTestId('tasks-from-notes-line-2'));
    expect(screen.getByTestId('tasks-from-notes-save')).toHaveTextContent('Make 2 tasks');
    await fireEvent.press(screen.getByTestId('tasks-from-notes-save'));
    await act(async () => undefined);

    expect(mockInsert).toHaveBeenCalledTimes(2);
    expect(mockInsert.mock.calls.map((call) => call[2])).toEqual([
      expect.objectContaining({
        title: 'bring the red book',
        due_date: '2026-11-23',
        source_kind: 'source.event',
        source_id: 'e1',
        shared: false,
      }),
      expect.objectContaining({ title: 'list questions', due_date: '2026-11-23' }),
    ]);
    // Counts and fixed values only, never the lines (NFR3-SEC-2).
    expect(mockTrack).toHaveBeenCalledWith(
      'task_created',
      expect.objectContaining({ source: 'event' }),
    );
    expect(mockTrack).toHaveBeenCalledWith('tasks_from_notes_created', {
      lines_count: 3,
      kept_count: 2,
    });
  });

  it("shares a helper's tasks and assigns them to the helper (D-25)", async () => {
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Harness role="caregiver" />
      </SafeAreaProvider>,
    );
    await fireEvent.press(screen.getByTestId('open'));
    await fireEvent.press(screen.getByTestId('tasks-from-notes-save'));
    await act(async () => undefined);
    expect(mockInsert.mock.calls[0]?.[2]).toMatchObject({ shared: true, assignee_user_id: 'me' });
  });

  it("notes that a private event's lines are its own, for a parent (SR3-L1, FR3-LINK-2)", async () => {
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Harness role="parent" privateSource />
      </SafeAreaProvider>,
    );
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.getByTestId('tasks-from-notes-private-source')).toHaveTextContent(
      /private event/,
    );
  });

  it("doesn't note an event shared with helpers", async () => {
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Harness role="parent" privateSource={false} />
      </SafeAreaProvider>,
    );
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.queryByTestId('tasks-from-notes-private-source')).toBeNull();
  });
});
