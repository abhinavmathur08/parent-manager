import { nextOpenOccurrence } from '@/features/tasks/chores';
import { draftFromTask, editValues } from '@/features/tasks/editor';
import { occurrenceId, type TaskOccurrenceRow, type TaskRow } from '@/features/tasks/tables';

const zone = 'America/New_York';
const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: 'bins',
  household_id: 'hh',
  version: 1,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: null,
  deleted_at: null,
  title: 'Take out the bins',
  template_item_id: null,
  notes: 'Recycling too',
  due_date: '2026-11-02',
  due_at: null,
  assignee_user_id: 'me',
  shared: false,
  reminder: 'reminder.morning',
  repeat: { freq: 'weekly', weekdays: [1] },
  after_done_days: null,
  rotation_user_ids: null,
  source_kind: 'source.event',
  source_id: 'e1',
  done: false,
  done_at: null,
  done_by: null,
  created_by: 'me',
  updated_by: 'me',
  lapsed_at: null,
  lapse_turn_user_id: null,
  paused: false,
  paused_at: null,
  resume_on: null,
  ...over,
});
const done = (date: string): TaskOccurrenceRow => ({
  id: occurrenceId('bins', date),
  household_id: 'hh',
  version: 1,
  created_at: null,
  updated_at: null,
  deleted_at: null,
  task_id: 'bins',
  original_date: date,
  assignee_user_id: 'me',
  skipped: date === '2026-11-09',
  skipped_at: null,
  skipped_by: null,
  done: date !== '2026-11-09',
  done_at: `${date}T15:00:00Z`,
  done_by: 'me',
});

describe('editing a saved task (S-45 from S-46)', () => {
  it('reads every field back, and writes it unchanged', () => {
    const row = task({ repeat: null, due_date: null, due_at: '2026-11-20T23:30:00Z' });
    const draft = draftFromTask(row, 'Take out the bins', zone, null);
    expect(draft).toMatchObject({
      due: 'time',
      date: '2026-11-20',
      minutes: 18 * 60 + 30,
      assigneeUserId: 'me',
      reminder: 'reminder.morning',
      notes: 'Recycling too',
      repeatMode: 'none',
    });
    expect(editValues(row, draft, 'Take out the bins', zone)).toEqual({
      title: 'Take out the bins',
      notes: 'Recycling too',
      due_date: null,
      due_at: '2026-11-20T23:30:00.000Z',
      assignee_user_id: 'me',
      shared: false,
      reminder: 'reminder.morning',
      repeat: null,
      after_done_days: null,
      rotation_user_ids: null,
    });
  });

  it('keeps an unedited checklist item as its ID, and stores edited text', () => {
    const row = task({ title: null, template_item_id: 'checklist_item.newborn.x', repeat: null });
    const draft = draftFromTask(row, 'Register the birth', zone, null);
    expect(editValues(row, draft, 'Register the birth', zone).title).toBeNull();
    expect(
      editValues(row, { ...draft, title: 'Register the birth today' }, 'Register the birth', zone)
        .title,
    ).toBe('Register the birth today');
  });
});

describe('a chore’s "this and future ones" (FR3-CHORE-5)', () => {
  const history = [done('2026-11-02'), done('2026-11-09'), done('2026-11-16')];
  const ctx = { timeZone: zone, weekStart: 7 as const, today: '2026-11-18' };

  it('starts the changed rule at the next open occurrence and keeps done and skipped history', () => {
    const row = task();
    const open = nextOpenOccurrence(row, history, ctx);
    expect(open?.originalDate).toBe('2026-11-23');
    const draft = draftFromTask(row, 'Take out the bins', zone, open!.originalDate);
    expect(draft).toMatchObject({ repeatMode: 'schedule', date: '2026-11-23' });
    // Change it to Thursdays.
    const values = editValues(
      row,
      { ...draft, repeat: { ...draft.repeat!, weekdays: [4] } },
      'Take out the bins',
      zone,
    );
    expect(values).toMatchObject({
      due_date: '2026-11-23',
      repeat: { freq: 'weekly', weekdays: [4] },
    });
    const changed = { ...row, ...values } as TaskRow;
    // The next is the first Thursday from there; nothing stored was touched.
    expect(nextOpenOccurrence(changed, history, ctx)?.originalDate).toBe('2026-11-26');
    expect(history.map((r) => [r.original_date, r.done, r.skipped])).toEqual([
      ['2026-11-02', true, false],
      ['2026-11-09', false, true],
      ['2026-11-16', true, false],
    ]);
  });

  it('switches to after-done and back', () => {
    const row = task({ repeat: null, after_done_days: 10 });
    const draft = draftFromTask(row, 'Descale the kettle', zone, '2026-11-26');
    expect(draft).toMatchObject({ repeatMode: 'after_done', afterDoneDays: 10 });
    expect(draft.repeat?.choice).toBe('weekly');
    expect(
      editValues(row, { ...draft, repeatMode: 'schedule' }, 'Descale the kettle', zone),
    ).toMatchObject({ after_done_days: null, repeat: { freq: 'weekly', weekdays: [4] } });
  });
});
