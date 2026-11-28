import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { StarterChecklistsScreen } from '@/features/checklists/starter-checklists-screen';

const mockInsert = jest.fn(async (..._args: unknown[]) => undefined);
let mockRows: Record<string, unknown[]> = {};
jest.mock('@/lib/sync', () => ({
  useSyncWriter: () => ({ insert: mockInsert }),
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
}));
let mockPeople: unknown[] = [];
jest.mock('@/features/people/data', () => ({ fetchPeople: async () => mockPeople }));
let mockSaved: unknown[] = [];
jest.mock('@/features/checklists/saved-templates', () => ({
  ...jest.requireActual('@/features/checklists/saved-templates'),
  fetchSavedTemplates: async () => mockSaved,
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));
let mockId = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockId}` }));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const onStarted = jest.fn();
const onOpen = jest.fn();
const onPremium = jest.fn();
const show = (region: 'US' | 'GB' = 'US', isParent = true, isPremium = false) =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <StarterChecklistsScreen
        household={{
          id: `hh-${region}-${isParent}-${mockPeople.length}`,
          region,
          locale: region === 'US' ? 'en-US' : 'en-GB',
          timeZone: 'America/New_York',
        }}
        isParent={isParent}
        onBack={jest.fn()}
        onStarted={onStarted}
        onOpenChecklist={onOpen}
        isPremium={isPremium}
        onPremiumRequired={onPremium}
      />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-11-28T17:00:00Z'), advanceTimers: true });
  mockInsert.mockClear();
  mockTrack.mockClear();
  onStarted.mockClear();
  mockPeople = [];
  mockId = 0;
  mockRows = {};
  mockSaved = [];
  onPremium.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('S-47 starter checklists (FR3-CHK-1, FR3-CHK-3)', () => {
  it('lists every template, and the stage first', async () => {
    mockPeople = [{ ageBand: 'infant_0_6m', dueMonth: null }];
    await show();
    expect(await screen.findByTestId('checklists-suggested')).toBeTruthy();
    expect(screen.getByTestId('checklists-template-first_weeks')).toBeTruthy();
    expect(screen.getByTestId('checklists-template-hospital_bag')).toBeTruthy();
    expect(screen.getByText('Suggested for you')).toBeTruthy();
  });

  it('starts "first weeks" with two items unticked', async () => {
    await show();
    await act(async () => undefined);
    await fireEvent.press(screen.getByTestId('checklists-template-first_weeks'));
    expect(screen.getByText('Start with 9 tasks')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('checklist-item-0'));
    await fireEvent.press(screen.getByTestId('checklist-item-1'));
    expect(screen.getByText('Start with 7 tasks')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('checklist-start'));

    expect(mockInsert).toHaveBeenNthCalledWith(1, 'checklists', 'id-1', {
      template_id: 'checklist.newborn.first_weeks',
      anchor_date: '2026-11-28',
    });
    const tasks = mockInsert.mock.calls.slice(1);
    expect(tasks).toHaveLength(7);
    expect(tasks[0]![2]).toMatchObject({
      title: null,
      assignee_user_id: null,
      source_kind: 'source.checklist',
      source_id: 'id-1',
    });
    expect(mockTrack).toHaveBeenCalledWith('checklist_started', {
      items_count: 7,
      items_removed_count: 2,
    });
    expect(onStarted).toHaveBeenCalledWith('id-1');
  });

  it('shows a GB household no US-only item (R3-CHK-1)', async () => {
    await show('GB');
    await act(async () => undefined);
    await fireEvent.press(screen.getByTestId('checklists-template-first_weeks'));
    expect(screen.queryByText(/Social Security/)).toBeNull();
  });

  it('leaves an expecting checklist undated without a due month', async () => {
    await show();
    await act(async () => undefined);
    await fireEvent.press(screen.getByTestId('checklists-template-hospital_bag'));
    expect(screen.getByTestId('checklist-preview-no-due-month')).toBeTruthy();
  });

  it('lists started checklists with their progress', async () => {
    mockRows = {
      checklists: [
        {
          id: 'c1',
          template_id: 'checklist.newborn.first_weeks',
          anchor_date: '2026-11-20',
          created_at: '2026-11-20T10:00:00Z',
          deleted_at: null,
        },
      ],
      tasks: [
        {
          id: 't1',
          source_kind: 'source.checklist',
          source_id: 'c1',
          done: true,
          deleted_at: null,
        },
        {
          id: 't2',
          source_kind: 'source.checklist',
          source_id: 'c1',
          done: false,
          deleted_at: null,
        },
        { id: 't3', source_kind: null, source_id: null, done: false, deleted_at: null },
      ],
    };
    await show();
    expect(screen.getByText('1 of 2 done')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('checklists-started-0'));
    expect(onOpen).toHaveBeenCalledWith('c1');
  });

  it('offers saved templates as Premium on Free (FR3-CHK-7)', async () => {
    await show();
    await fireEvent.press(screen.getByTestId('checklists-saved-premium'));
    expect(onPremium).toHaveBeenCalled();
  });

  it('applies a saved template as a checklist with offsets from today', async () => {
    mockSaved = [
      {
        id: 'tpl',
        name: 'Weekend away',
        items: [{ position: 0, title: 'Pack the car', template_item_id: null, due_offset_days: 2 }],
      },
    ];
    await show('US', true, true);
    await fireEvent.press(await screen.findByTestId('checklists-saved-0'));
    await fireEvent.press(screen.getByTestId('saved-template-start'));
    expect(mockInsert).toHaveBeenNthCalledWith(1, 'checklists', 'id-1', {
      template_id: null,
      saved_template_id: 'tpl',
      anchor_date: '2026-11-28',
    });
    expect(mockInsert).toHaveBeenNthCalledWith(
      2,
      'tasks',
      'id-2',
      expect.objectContaining({ title: 'Pack the car', due_date: '2026-11-30', source_id: 'id-1' }),
    );
    expect(mockTrack).toHaveBeenCalledWith('task_template_applied', { items_count: 1 });
    expect(onStarted).toHaveBeenCalledWith('id-1');
  });

  it('is for parents only (T11)', async () => {
    await show('US', false);
    expect(screen.getByTestId('checklists-parents')).toBeTruthy();
  });
});
