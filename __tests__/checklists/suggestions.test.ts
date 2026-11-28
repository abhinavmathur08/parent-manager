import { checklistSuggestions } from '@/features/checklists/suggestions';
import { dismissalId } from '@/features/checklists/tables';

const ids = (options: Parameters<typeof checklistSuggestions>[0]) =>
  checklistSuggestions(options).map((t) => t.id);

describe('checklist suggestions (FR3-CHK-2)', () => {
  it("suggests the stage's templates nobody started or dismissed", () => {
    expect(ids({ stage: 'infant_0_6m', region: 'US', started: [], dismissed: [] })).toEqual([
      'checklist.newborn.first_weeks',
      'checklist.newborn.home_routines',
    ]);
    expect(
      ids({
        stage: 'infant_0_6m',
        region: 'US',
        started: ['checklist.newborn.first_weeks'],
        dismissed: ['checklist.newborn.home_routines'],
      }),
    ).toEqual([]);
  });

  it('suggests nothing new when the youngest moves from 0-6 to 6-12 months', () => {
    expect(ids({ stage: 'infant_6_12m', region: 'US', started: [], dismissed: [] })).toEqual([]);
  });

  it("brings a new stage's templates after expecting", () => {
    const dismissed = [
      'checklist.expecting.prepare_home',
      'checklist.expecting.hospital_bag',
      'checklist.expecting.paperwork',
    ];
    expect(ids({ stage: 'expecting', region: 'GB', started: [], dismissed })).toEqual([]);
    expect(ids({ stage: 'infant_0_6m', region: 'GB', started: [], dismissed })).toHaveLength(2);
  });

  it('suggests nothing without a stage', () => {
    expect(ids({ stage: null, region: 'AU', started: [], dismissed: [] })).toEqual([]);
  });

  it('names a dismissal the same on every device', () => {
    expect(dismissalId('hh', 'checklist.newborn.first_weeks')).toBe(
      dismissalId('hh', 'checklist.newborn.first_weeks'),
    );
    expect(dismissalId('hh', 'checklist.newborn.first_weeks')).not.toBe(
      dismissalId('hh2', 'checklist.newborn.first_weeks'),
    );
  });
});
