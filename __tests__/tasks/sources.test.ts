import { newTaskDraft, prefilledDraft, taskValues } from '@/features/tasks/editor';
import { sourceAnalytics, sourceLabelKey, sourceState } from '@/features/tasks/sources';

const now = new Date('2026-11-18T17:00:00Z');
const zone = 'America/New_York';

describe('tasks made from other modules (FR3-LINK-1, FR3-LINK-2, R3-LINK-1)', () => {
  it('prefills the title and due day and links the source, written as a kind and an ID', () => {
    const draft = prefilledDraft(newTaskDraft(now, zone, 'me', true), {
      title: '  Lasagne  ',
      date: '2026-11-20',
      source: { kind: 'source.plan_entry', id: 'e1' },
    });
    expect(draft).toMatchObject({ title: 'Lasagne', due: 'date', date: '2026-11-20' });
    expect(taskValues(draft, zone, 'me')).toMatchObject({
      title: 'Lasagne',
      due_date: '2026-11-20',
      due_at: null,
      source_kind: 'source.plan_entry',
      source_id: 'e1',
    });
  });

  it('leaves the due empty when the source has none, and keeps a title within the limit', () => {
    const draft = prefilledDraft(newTaskDraft(now, zone, 'me', true), {
      title: 'x'.repeat(250),
      date: null,
      source: { kind: 'source.grocery_item', id: 'milk' },
    });
    expect(draft.due).toBe('none');
    expect(draft.title).toHaveLength(200);
  });

  it('writes no source for a task added on the Tasks tab', () => {
    expect(taskValues(newTaskDraft(now, zone, 'me', true), zone, 'me')).toMatchObject({
      source_kind: null,
      source_id: null,
    });
  });

  it('records the source kind only (task_created)', () => {
    expect(sourceAnalytics(null)).toBe('manual');
    expect(sourceAnalytics('source.grocery_item')).toBe('grocery_item');
    expect(sourceLabelKey('source.plan_entry')).toBe('tasks.source.plan_entry');
  });
});

describe("a task's source chip (FR3-LINK-5, R3-ACC-2)", () => {
  const live = { deleted_at: null };
  const tombstone = { deleted_at: '2026-11-18T00:00:00Z' };

  it('opens a source on the device, and says a deleted one is no longer available', () => {
    expect(sourceState('source.grocery_item', live, { isParent: true })).toBe('open');
    expect(sourceState('source.grocery_item', tombstone, { isParent: false })).toBe('gone');
    expect(sourceState('source.plan_entry', undefined, { isParent: false })).toBe('gone');
  });

  it("shows a helper only the kind of an event or document they can't see", () => {
    expect(sourceState('source.event', undefined, { isParent: false })).toBe('hidden');
    expect(sourceState('source.document', undefined, { isParent: false })).toBe('hidden');
    expect(sourceState('source.event', undefined, { isParent: true })).toBe('gone');
  });
});
