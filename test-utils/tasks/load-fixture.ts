import { occurrenceId, type TaskOccurrenceRow, type TaskRow } from '@/features/tasks/tables';

/** A household's tasks on Wednesday 2026-11-18 in New York, weeks from Sunday (T-05). */
export const NOW = new Date('2026-11-18T17:00:00Z');

export const task = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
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
  created_by: 'me',
  updated_by: 'me',
  lapsed_at: null,
  lapse_turn_user_id: null,
  paused: false,
  paused_at: null,
  resume_on: null,
  ...over,
});

const occurrence = (taskId: string, date: string, by: string, at: string): TaskOccurrenceRow => ({
  id: occurrenceId(taskId, date),
  household_id: 'hh',
  version: 1,
  created_at: null,
  updated_at: null,
  deleted_at: null,
  task_id: taskId,
  original_date: date,
  assignee_user_id: by,
  skipped: false,
  skipped_at: null,
  skipped_by: null,
  done: true,
  done_at: at,
  done_by: by,
});

export const TASKS: TaskRow[] = [
  task('overdue-mine', { due_date: '2026-11-17', assignee_user_id: 'me' }),
  task('anytime-mine', { assignee_user_id: 'me' }),
  task('friday-sam', { due_date: '2026-11-20', assignee_user_id: 'sam' }),
  task('anyone'),
  task('done-sam', { done: true, done_by: 'sam', done_at: '2026-11-16T15:00:00Z' }),
  // 22:00 on Saturday 14 November in New York: last week, though Sunday in UTC.
  task('done-mine-late', { done: true, done_by: 'me', done_at: '2026-11-15T03:00:00Z' }),
  task('done-mine-old', { done: true, done_by: 'me', done_at: '2026-11-02T15:00:00Z' }),
  task('deleted', { assignee_user_id: 'me', deleted_at: '2026-11-17T00:00:00Z' }),
  // Daily from Tuesday, taking turns: me, then Sam.
  task('bins', {
    created_at: '2026-11-02T00:00:00Z',
    due_date: '2026-11-17',
    repeat: { freq: 'daily' },
    rotation_user_ids: ['me', 'sam'],
  }),
  // Mondays, for anyone, never done: one overdue occurrence.
  task('plants', { due_date: '2026-11-02', repeat: { freq: 'weekly', weekdays: [1] } }),
];

export const OCCURRENCES: TaskOccurrenceRow[] = [
  occurrence('bins', '2026-11-17', 'me', '2026-11-17T20:00:00Z'),
];
