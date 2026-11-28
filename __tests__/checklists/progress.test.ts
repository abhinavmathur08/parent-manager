import { checklistProgress, checklistTasks, liveChecklists } from '@/features/checklists/progress';
import type { ChecklistRow } from '@/features/checklists/tables';
import type { TaskRow } from '@/features/tasks/tables';

const t = (id: string, over: Partial<TaskRow>) =>
  ({
    id,
    deleted_at: null,
    done: false,
    source_kind: 'source.checklist',
    source_id: 'c1',
    ...over,
  }) as TaskRow;

describe('checklist progress (FR3-CHK-6)', () => {
  it('counts the live tasks made from the checklist', () => {
    const tasks = checklistTasks(
      [
        t('a', { done: true }),
        t('b', {}),
        t('c', { deleted_at: '2026-11-28T00:00:00Z' }),
        t('d', { source_id: 'c2' }),
        t('e', { source_kind: 'source.event' }),
      ],
      'c1',
    );
    expect(tasks.map((task) => task.id)).toEqual(['a', 'b']);
    expect(checklistProgress(tasks)).toEqual({ done: 1, total: 2 });
  });

  it('lists live checklists newest first', () => {
    const row = (id: string, created_at: string, deleted_at: string | null = null) =>
      ({ id, created_at, deleted_at }) as ChecklistRow;
    expect(
      liveChecklists([
        row('old', '2026-11-01T00:00:00Z'),
        row('new', '2026-11-20T00:00:00Z'),
        row('gone', '2026-11-25T00:00:00Z', '2026-11-26T00:00:00Z'),
      ]).map((r) => r.id),
    ).toEqual(['new', 'old']);
  });
});
