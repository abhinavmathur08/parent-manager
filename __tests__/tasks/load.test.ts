import { buildLoad, buildTrends } from '@/features/tasks/load';

import { NOW, OCCURRENCES, TASKS } from '../../test-utils/tasks/load-fixture';

const options = { timeZone: 'America/New_York', weekStart: 7 as const, now: NOW };

describe("who's carrying what (FR3-LOAD-1)", () => {
  it('counts open, overdue and done this week and last for each member, and the unassigned', () => {
    const load = buildLoad(TASKS, OCCURRENCES, ['me', 'sam', 'nanny'], options);
    expect(load.members).toEqual([
      { userId: 'me', open: 2, overdue: 1, doneThisWeek: 1, doneLastWeek: 1 },
      // Today's bins are Sam's turn.
      { userId: 'sam', open: 2, overdue: 0, doneThisWeek: 1, doneLastWeek: 0 },
      { userId: 'nanny', open: 0, overdue: 0, doneThisWeek: 0, doneLastWeek: 0 },
    ]);
    // "anyone", and the plants' one overdue occurrence.
    expect(load.unassigned).toBe(2);
  });

  it('keeps the order it was given, whatever the counts (FR3-LOAD-3)', () => {
    const load = buildLoad(TASKS, OCCURRENCES, ['nanny', 'sam', 'me'], options);
    expect(load.members.map((m) => m.userId)).toEqual(['nanny', 'sam', 'me']);
  });

  it('counts weeks from the household’s week start', () => {
    const monday = buildLoad(TASKS, OCCURRENCES, ['me', 'sam'], { ...options, weekStart: 1 });
    // From Monday 16 November, Saturday's is last week, and Sam's Monday is this week.
    expect(monday.members.map((m) => [m.doneThisWeek, m.doneLastWeek])).toEqual([
      [1, 1],
      [1, 0],
    ]);
  });
});

describe('trends (FR3-LOAD-2)', () => {
  it('counts done per member per week, and the chores each did most', () => {
    const trends = buildTrends(TASKS, OCCURRENCES, ['me', 'sam'], { ...options, weeks: 3 });
    expect(trends.weeks).toEqual(['2026-11-01', '2026-11-08', '2026-11-15']);
    expect(trends.members).toEqual([
      { userId: 'me', done: [1, 1, 1], chores: [{ taskId: 'bins', count: 1 }] },
      { userId: 'sam', done: [0, 0, 1], chores: [] },
    ]);
  });
});
