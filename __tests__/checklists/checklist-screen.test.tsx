import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ChecklistScreen } from '@/features/checklists/checklist-screen';

let mockRows: Record<string, unknown[]> = {};
const mockUpdate = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/sync', () => ({
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
  useSyncWriter: () => ({ update: mockUpdate }),
}));
const mockSave = jest.fn(async (..._args: unknown[]) => 'tpl');
jest.mock('@/features/checklists/saved-templates', () => ({
  ...jest.requireActual('@/features/checklists/saved-templates'),
  fetchSavedTemplates: async () => [],
  saveTemplate: (...a: unknown[]) => mockSave(...a),
}));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const task = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  household_id: 'hh',
  version: 1,
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-20T10:00:00Z',
  deleted_at: null,
  title: null,
  template_item_id: 'checklist_item.newborn.agree_visitors',
  notes: null,
  due_date: null,
  due_at: null,
  assignee_user_id: null,
  shared: false,
  reminder: null,
  repeat: null,
  after_done_days: null,
  rotation_user_ids: null,
  source_kind: 'source.checklist',
  source_id: 'c1',
  done: false,
  done_at: null,
  done_by: null,
  created_by: 'me',
  updated_by: 'me',
  ...over,
});
const onOpenTask = jest.fn();
const onPremium = jest.fn();
const show = (isPremium = false) =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ChecklistScreen
        checklistId="c1"
        household={{ id: 'hh', locale: 'en-US', timeZone: 'America/New_York' }}
        userId="me"
        isParent
        isPremium={isPremium}
        onPremiumRequired={onPremium}
        onBack={jest.fn()}
        onOpenTask={onOpenTask}
      />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-11-28T17:00:00Z'), advanceTimers: true });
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
      task('t1', { due_date: '2026-11-28' }),
      task('t2', { done: true, done_at: '2026-11-27T10:00:00Z' }),
      task('t3', { template_item_id: 'checklist_item.newborn.apply_for_passport' }),
      task('other', { source_id: 'c2' }),
    ],
  };
  mockUpdate.mockClear();
  mockTrack.mockClear();
  onOpenTask.mockClear();
  onPremium.mockClear();
  mockSave.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('S-48 checklist (FR3-CHK-6)', () => {
  it('shows progress in text and groups its tasks by due', async () => {
    await show();
    expect(screen.getByText('First weeks')).toBeTruthy();
    expect(screen.getByText('1 of 3 done')).toBeTruthy();
    expect(screen.getByTestId('checklist-today-0')).toBeTruthy();
    expect(screen.getByTestId('checklist-anytime-0')).toBeTruthy();
    expect(screen.getByTestId('checklist-done-0')).toBeTruthy();
    expect(screen.queryByTestId('checklist-anytime-1')).toBeNull();
  });

  it('records checklist_completed with a count when the last item is done', async () => {
    mockRows.tasks = [task('t1', { done: true }), task('t2')];
    await show();
    await fireEvent.press(screen.getByTestId('checklist-anytime-0-check'));
    expect(mockUpdate).toHaveBeenCalledWith('tasks', 't2', { done: true });
    expect(mockTrack).toHaveBeenCalledWith('checklist_completed', { items_count: 2 });
  });

  it('opens the Premium sheet to save as a template on Free (FR3-CHK-7)', async () => {
    await show(false);
    await fireEvent.press(screen.getByTestId('checklist-save-template'));
    expect(onPremium).toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('saves the checklist as a template on Premium, with offsets', async () => {
    await show(true);
    await fireEvent.press(screen.getByTestId('checklist-save-template'));
    expect(screen.getByTestId('save-template-name').props.value).toBe('First weeks');
    await fireEvent.press(screen.getByTestId('save-template-item-1'));
    await fireEvent.press(screen.getByTestId('save-template-save'));
    expect(mockSave).toHaveBeenCalledWith('hh', 'First weeks', [
      expect.objectContaining({ position: 0, due_offset_days: 0 }),
      expect.objectContaining({ position: 1, due_offset_days: null }),
    ]);
    expect(mockTrack).toHaveBeenCalledWith('task_template_saved', { items_count: 2 });
  });

  it('says when the checklist is gone', async () => {
    mockRows.checklists = [];
    await show();
    expect(screen.getByTestId('checklist-missing-state')).toBeTruthy();
  });
});
