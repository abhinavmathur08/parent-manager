import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useTaskEditor } from '@/features/tasks/use-task-editor';

jest.mock('expo-sqlite/kv-store', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItemSync: (key: string) => store.get(key) ?? null,
      setItemSync: (key: string, value: string) => void store.set(key, value),
      removeItemSync: (key: string) => store.delete(key),
      getAllKeys: async () => [...store.keys()],
      removeItem: async (key: string) => void store.delete(key),
    },
  };
});
let mockUuid = 0;
jest.mock('expo-crypto', () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++mockUuid).padStart(12, '0')}`,
}));
const mockInsert = jest.fn(async (..._args: unknown[]) => ({}));
let mockTasks: unknown[] = [];
jest.mock('@/lib/sync', () => ({
  useSyncWriter: () => ({ insert: mockInsert }),
  useSyncedRows: (table: string) => ({ rows: table === 'tasks' ? mockTasks : [], loading: false }),
}));
jest.mock('@/features/household/members', () => ({
  fetchMembers: async () => [
    { userId: 'me', role: 'parent', joinedAt: '', displayName: 'Sam' },
    { userId: 'partner', role: 'parent', joinedAt: '', displayName: 'Alex' },
    { userId: 'nanny', role: 'caregiver', joinedAt: '', displayName: 'Jo' },
  ],
}));
let mockPremium = false;
jest.mock('@/features/subscription/entitlement', () => ({
  useEntitlement: () => ({ isPremium: mockPremium }),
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

function Harness({ isParent = true }: { isParent?: boolean }) {
  const editor = useTaskEditor({
    householdId: 'hh',
    locale: 'en-US',
    timeZone: 'America/New_York',
    userId: 'me',
    isParent,
  });
  return (
    <>
      <Pressable onPress={() => editor.open()} testID="open">
        <Text>open</Text>
      </Pressable>
      {editor.sheet}
    </>
  );
}

const show = async (isParent?: boolean) => {
  const view = await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <Harness isParent={isParent} />
    </SafeAreaProvider>,
  );
  await act(async () => undefined);
  return view;
};

beforeEach(() => {
  // Wednesday 2026-11-18 in New York.
  jest.useFakeTimers({ now: new Date('2026-11-18T17:00:00Z'), advanceTimers: true });
  mockInsert.mockClear();
  mockTrack.mockClear();
  mockOpenPremium.mockClear();
  mockPremium = false;
  mockTasks = [];
});
afterEach(() => jest.useRealTimers());

const chore = (id: string) => ({
  id,
  deleted_at: null,
  repeat: { freq: 'daily' },
  after_done_days: null,
});
const addChore = async (title: string) => {
  await fireEvent.press(screen.getByTestId('open'));
  await fireEvent.changeText(screen.getByTestId('task-title'), title);
};

describe('chores in S-45 (FR3-CHORE-1, FR3-CHORE-4, FR3-CHORE-7)', () => {
  it('repeats on a schedule from today, recording chore_created', async () => {
    const view = await show();
    await addChore('Take out the bins');
    await fireEvent.press(screen.getByTestId('task-repeat-schedule'));
    // Weekly on the due's weekday by default; add Monday.
    await fireEvent.press(screen.getByTestId('task-repeat-rule-day-1'));
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    expect(mockInsert).toHaveBeenCalledWith(
      'tasks',
      expect.any(String),
      expect.objectContaining({
        due_date: '2026-11-18',
        repeat: { freq: 'weekly', weekdays: [1, 3] },
        after_done_days: null,
        rotation_user_ids: null,
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      'task_created',
      expect.objectContaining({ repeats: true, has_due: true }),
    );
    expect(mockTrack).toHaveBeenCalledWith('chore_created', {
      mode: 'schedule',
      rotation_count: 0,
    });
    await view.unmount();
  });

  it('repeats N days after it\u2019s done', async () => {
    const view = await show();
    await addChore('Descale the kettle');
    await fireEvent.press(screen.getByTestId('task-repeat-after_done'));
    await fireEvent.press(screen.getByTestId('task-after-done-days-increase'));
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    expect(mockInsert).toHaveBeenCalledWith(
      'tasks',
      expect.any(String),
      expect.objectContaining({ repeat: null, after_done_days: 8 }),
    );
    expect(mockTrack).toHaveBeenCalledWith('chore_created', {
      mode: 'after_done',
      rotation_count: 0,
    });
    await view.unmount();
  });

  it('takes turns on Premium, in the order picked, starting with the first', async () => {
    mockPremium = true;
    const view = await show();
    await addChore('Take out the bins');
    await fireEvent.press(screen.getByTestId('task-repeat-schedule'));
    await fireEvent.press(await screen.findByTestId('task-turn-0'));
    expect(screen.getByTestId('task-turns-more')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('task-turn-me'));
    expect(screen.getByTestId('task-turn-0')).toHaveTextContent('1. Alex');
    expect(screen.getByTestId('task-turn-me')).toHaveTextContent('2. Me');
    // The turn order stands in for the assignee.
    expect(screen.queryByTestId('task-assignee-anyone')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    expect(mockInsert).toHaveBeenCalledWith(
      'tasks',
      expect.any(String),
      expect.objectContaining({
        rotation_user_ids: ['partner', 'me'],
        assignee_user_id: 'partner',
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith('chore_created', {
      mode: 'schedule',
      rotation_count: 2,
    });
    await view.unmount();
  });

  it('hides turns on Free, and stops a repeat at the free cap', async () => {
    const view = await show();
    await addChore('Water the plants');
    await fireEvent.press(screen.getByTestId('task-repeat-schedule'));
    expect(screen.queryByTestId('task-turn-me')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    await view.unmount();

    mockTasks = [chore('a'), chore('b'), chore('c')];
    const capped = await show();
    await addChore('Water the plants');
    expect(screen.getByTestId('task-repeat-capped')).toHaveTextContent(
      /Free households can have 3 repeating chores/,
    );
    expect(screen.queryByTestId('task-repeat-schedule')).toBeNull();
    await capped.unmount();
  });

  it('stops the repeat when the due is taken away, and offers none to helpers', async () => {
    const view = await show();
    await addChore('Take out the bins');
    await fireEvent.press(screen.getByTestId('task-repeat-schedule'));
    await fireEvent.press(screen.getByTestId('task-due-none'));
    await act(async () => fireEvent.press(screen.getByTestId('task-save')));
    expect(mockInsert).toHaveBeenCalledWith(
      'tasks',
      expect.any(String),
      expect.objectContaining({ due_date: null, repeat: null }),
    );
    await view.unmount();

    const helper = await show(false);
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.queryByTestId('task-repeat-none')).toBeNull();
    await helper.unmount();
  });

  it('opens the Premium sheet from each Free gate, keeping the draft (FR3-PAY-1)', async () => {
    mockTasks = [chore('a'), chore('b'), chore('c')];
    const view = await show();
    await addChore('Water the plants');
    await fireEvent.press(screen.getByTestId('task-repeat-premium'));
    expect(mockOpenPremium).toHaveBeenLastCalledWith('recurring_chore', { afterSheet: true });
    // The editor closed for the sheet; opening it again brings the draft back.
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.getByTestId('task-title')).toHaveProp('value', 'Water the plants');
    await fireEvent.press(screen.getByTestId('task-shared-premium'));
    expect(mockOpenPremium).toHaveBeenLastCalledWith('helper_tasks', { afterSheet: true });
    await view.unmount();

    mockTasks = [];
    const turns = await show();
    await addChore('Bins');
    await fireEvent.press(screen.getByTestId('task-repeat-schedule'));
    await fireEvent.press(screen.getByTestId('task-turns-premium'));
    expect(mockOpenPremium).toHaveBeenLastCalledWith('chore_rotation', { afterSheet: true });
    await turns.unmount();
  });

  it('shows no Premium prompts on Premium or to helpers', async () => {
    mockPremium = true;
    const premium = await show();
    await addChore('Bins');
    expect(screen.queryByTestId('task-shared-premium')).toBeNull();
    expect(screen.getByTestId('task-shared')).toBeOnTheScreen();
    await premium.unmount();

    mockPremium = false;
    const helper = await show(false);
    await fireEvent.press(screen.getByTestId('open'));
    expect(screen.queryByTestId('task-shared-premium')).toBeNull();
    await helper.unmount();
  });

  it("doesn't count paused chores toward the free cap (FR3-CHORE-7)", async () => {
    mockTasks = [chore('a'), chore('b'), { ...chore('c'), paused: true }];
    const view = await show();
    await addChore('Water the plants');
    expect(screen.queryByTestId('task-repeat-capped')).toBeNull();
    expect(screen.getByTestId('task-repeat-schedule')).toBeOnTheScreen();
    await view.unmount();
  });
});
