import type { ChildAgeBand } from '@/features/people/codes';
import type { Region } from '@/i18n';

import { suggestedTemplates, type StarterTemplate } from './templates';

/**
 * Which starter checklists the Tasks tab suggests (FR3-CHK-2): the household stage's templates
 * in its region that no parent has started or dismissed. Each is suggested until then, so a stage
 * change (an age band edited on S-28) brings the new stage's templates once, and a stage with no
 * templates yet, such as 6 to 12 months, suggests nothing. Pure, so it's tested on its own.
 */
export function checklistSuggestions(options: {
  stage: ChildAgeBand | null;
  region: Region;
  started: Iterable<string>;
  dismissed: Iterable<string>;
}): StarterTemplate[] {
  if (!options.stage) return [];
  const hidden = new Set([...options.started, ...options.dismissed]);
  return suggestedTemplates(options.stage, options.region).filter((t) => !hidden.has(t.id));
}
