import { useEffect, useState } from 'react';

import { onSignOut } from '@/features/auth/sign-out';
import { CHILD_AGE_BANDS, type ChildAgeBand, type DueMonth } from '@/features/people/codes';
import { fetchPeople, type Person } from '@/features/people/data';

/**
 * The household's stage (D-6, spec glossary): its youngest child's age band, or expecting, and
 * the earliest due month when expecting (FR3-CHK-4). Null with no children.
 */
export type HouseholdStage = { stage: ChildAgeBand; dueMonth: DueMonth | null };

export function householdStage(
  people: readonly Pick<Person, 'ageBand' | 'dueMonth'>[],
): HouseholdStage | null {
  const children = people.filter((p) => (CHILD_AGE_BANDS as readonly string[]).includes(p.ageBand));
  if (!children.length) return null;
  const rank = (band: string) => (CHILD_AGE_BANDS as readonly string[]).indexOf(band);
  const stage = children.reduce(
    (youngest, p) => (rank(p.ageBand) < rank(youngest) ? (p.ageBand as ChildAgeBand) : youngest),
    children[0]!.ageBand as ChildAgeBand,
  );
  const dueMonths = children
    .filter((p) => p.ageBand === 'expecting' && p.dueMonth)
    .map((p) => p.dueMonth as DueMonth)
    .sort();
  return { stage, dueMonth: stage === 'expecting' ? (dueMonths[0] ?? null) : null };
}

type State = { stage: HouseholdStage | null; status: 'loading' | 'ready' | 'unavailable' };

// The last stage fetched this session, so checklists opened offline after one online load still
// suggest and date. Memory only: expecting status and the due month are health-related (AS3-3),
// so this goes with the app process and is cleared on sign-out. People aren't synced.
let cache: { householdId: string; stage: HouseholdStage | null } | null = null;

/** The household's stage from its people (online, then this session's copy). */
export function useHouseholdStage(householdId: string): State {
  const cached = cache?.householdId === householdId ? cache : null;
  const [state, setState] = useState<State>(
    cached ? { stage: cached.stage, status: 'ready' } : { stage: null, status: 'loading' },
  );

  useEffect(() => {
    let active = true;
    fetchPeople(householdId).then(
      (people) => {
        const stage = householdStage(people);
        cache = { householdId, stage };
        if (active) setState({ stage, status: 'ready' });
      },
      () => {
        if (active)
          setState((s) => (s.status === 'ready' ? s : { stage: null, status: 'unavailable' }));
      },
    );
    return () => {
      active = false;
    };
  }, [householdId]);

  return state;
}

export function clearStageCache(): void {
  cache = null;
}

onSignOut(clearStageCache);
