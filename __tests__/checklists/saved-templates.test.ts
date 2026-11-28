import {
  applySavedTemplate,
  isPremiumRefusal,
  templateItemsFromTasks,
  type SavedTemplate,
} from '@/features/checklists/saved-templates';
import type { TaskRow } from '@/features/tasks/tables';

const task = (id: string, over: Partial<TaskRow>) =>
  ({
    id,
    title: null,
    template_item_id: null,
    due_date: null,
    due_at: null,
    created_at: `2026-11-20T10:00:0${id.length}Z`,
    ...over,
  }) as TaskRow;

describe('saving tasks as a template (FR3-CHK-7)', () => {
  it('keeps titles or starter IDs, dated first, with offsets from the earliest date', () => {
    const items = templateItemsFromTasks(
      [
        task('a', { title: 'Anytime one' }),
        task('bb', {
          template_item_id: 'checklist_item.newborn.register_birth',
          due_date: '2026-12-05',
        }),
        task('ccc', { title: 'Book the cot', due_date: '2026-12-01' }),
        // A timed task counts by its day in the household's timezone.
        task('dddd', { title: 'Call', due_at: '2026-12-03T03:00:00Z' }),
      ],
      'America/New_York',
    );
    expect(items).toEqual([
      { position: 0, title: 'Book the cot', template_item_id: null, due_offset_days: 0 },
      { position: 1, title: 'Call', template_item_id: null, due_offset_days: 1 },
      {
        position: 2,
        title: null,
        template_item_id: 'checklist_item.newborn.register_birth',
        due_offset_days: 4,
      },
      { position: 3, title: 'Anytime one', template_item_id: null, due_offset_days: null },
    ]);
  });

  it('stores an edited starter item as its text only', () => {
    const [item] = templateItemsFromTasks(
      [task('a', { title: 'Edited', template_item_id: 'checklist_item.newborn.register_birth' })],
      'UTC',
    );
    expect(item).toMatchObject({ title: 'Edited', template_item_id: null });
  });
});

describe('applying a template (FR3-CHK-7)', () => {
  const template: SavedTemplate = {
    id: 'tpl',
    name: 'Weekend away',
    items: [
      {
        position: 1,
        title: null,
        template_item_id: 'checklist_item.newborn.agree_visitors',
        due_offset_days: null,
      },
      { position: 0, title: 'Pack the car', template_item_id: null, due_offset_days: 2 },
    ],
  };

  it('creates a checklist naming it, with offsets from today', () => {
    const apply = applySavedTemplate(template, { checklistId: 'c1', today: '2026-11-30' });
    expect(apply.checklist).toEqual({
      template_id: null,
      saved_template_id: 'tpl',
      anchor_date: '2026-11-30',
    });
    expect(apply.tasks).toEqual([
      expect.objectContaining({ title: 'Pack the car', due_date: '2026-12-02', source_id: 'c1' }),
      expect.objectContaining({
        title: null,
        template_item_id: 'checklist_item.newborn.agree_visitors',
        due_date: null,
        assignee_user_id: null,
        source_kind: 'source.checklist',
      }),
    ]);
  });

  it("recognises the server's Premium refusal", () => {
    expect(isPremiumRefusal({ code: '42501' })).toBe(true);
    expect(isPremiumRefusal({ code: '23514' })).toBe(false);
    expect(isPremiumRefusal(null)).toBe(false);
  });
});
