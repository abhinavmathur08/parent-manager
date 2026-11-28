import { render, screen, fireEvent } from '@testing-library/react-native';

import { ChecklistSuggestion } from '@/features/checklists/checklist-suggestion';
import { dismissalId } from '@/features/checklists/tables';

let mockRows: Record<string, unknown[]> = {};
const mockInsert = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/sync', () => ({
  useSyncedRows: (table: string) => ({ rows: mockRows[table] ?? [], loading: false }),
  useSyncWriter: () => ({ insert: mockInsert }),
}));
let mockPeople: unknown[] = [];
jest.mock('@/features/people/data', () => ({ fetchPeople: async () => mockPeople }));
const mockTrack = jest.fn();
jest.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => mockTrack(...a) }));

let household = 0;
const onOpen = jest.fn();
const show = () =>
  render(
    <ChecklistSuggestion household={{ id: `hh${++household}`, region: 'US' }} onOpen={onOpen} />,
  );

beforeEach(() => {
  mockRows = {};
  mockPeople = [{ ageBand: 'infant_0_6m', dueMonth: null }];
  mockInsert.mockClear();
  mockTrack.mockClear();
  onOpen.mockClear();
});

describe('the Tasks tab checklist suggestion (FR3-CHK-2)', () => {
  it("suggests the stage's checklists and opens one", async () => {
    await show();
    expect(await screen.findByTestId('checklist-suggestion')).toBeTruthy();
    expect(mockTrack).toHaveBeenCalledWith('checklist_suggested', {});
    await fireEvent.press(screen.getByTestId('checklist-suggestion-0'));
    expect(onOpen).toHaveBeenCalledWith('checklist.newborn.first_weeks');
  });

  it('dismisses them for the household with stable IDs', async () => {
    await show();
    await screen.findByTestId('checklist-suggestion');
    await fireEvent.press(screen.getByTestId('checklist-suggestion-dismiss'));
    expect(mockInsert).toHaveBeenCalledWith(
      'checklist_dismissals',
      dismissalId(`hh${household}`, 'checklist.newborn.first_weeks'),
      { template_id: 'checklist.newborn.first_weeks' },
    );
    expect(mockInsert).toHaveBeenCalledTimes(2);
  });

  it('stays hidden once dismissed, as synced from the partner', async () => {
    mockRows = {
      checklist_dismissals: [
        { id: 'd1', template_id: 'checklist.newborn.first_weeks', deleted_at: null },
        { id: 'd2', template_id: 'checklist.newborn.home_routines', deleted_at: null },
      ],
    };
    await show();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('checklist-suggestion')).toBeNull();
  });
});
