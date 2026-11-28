import { householdStage } from '@/features/checklists/stage';
import { checklistAnchor, startChecklist, suggestedDue } from '@/features/checklists/start';
import { starterTemplate, type StarterTemplate } from '@/features/checklists/templates';

const template = (over: Partial<StarterTemplate> = {}): StarterTemplate => ({
  id: 'checklist.expecting.hospital_bag',
  stage: 'expecting',
  regions: ['US'],
  items: [
    { id: 'checklist_item.expecting.pack_parent_bag', dueOffsetDays: -42 },
    { id: 'checklist_item.expecting.pack_birth_preferences', dueOffsetDays: null },
    { id: 'checklist_item.expecting.plan_route', dueOffsetDays: -7 },
  ],
  ...over,
});

describe('suggested due dates (FR3-CHK-4)', () => {
  it('counts from the first of the due month when expecting', () => {
    expect(checklistAnchor(template(), { today: '2026-11-28', dueMonth: '2027-04' })).toBe(
      '2027-04-01',
    );
    expect(suggestedDue({ dueOffsetDays: -42 }, '2027-04-01', '2026-11-28')).toBe('2027-02-18');
  });

  it('counts from the start day for a baby', () => {
    const newborn = template({ stage: 'infant_0_6m' });
    expect(checklistAnchor(newborn, { today: '2026-11-28', dueMonth: '2027-04' })).toBe(
      '2026-11-28',
    );
    expect(suggestedDue({ dueOffsetDays: 7 }, '2026-11-28', '2026-11-28')).toBe('2026-12-05');
  });

  it('leaves Anytime for no offset, a health item, or no due month', () => {
    expect(suggestedDue({ dueOffsetDays: null }, '2027-04-01', '2026-11-28')).toBeNull();
    // Health items never get a date, even if the data had one (FR3-CHK-8).
    expect(
      suggestedDue({ dueOffsetDays: -7, review: ['health'] }, '2027-04-01', '2026-11-28'),
    ).toBeNull();
    expect(checklistAnchor(template(), { today: '2026-11-28', dueMonth: null })).toBeNull();
    expect(suggestedDue({ dueOffsetDays: -7 }, null, '2026-11-28')).toBeNull();
  });

  it('brings a date already past to today', () => {
    expect(suggestedDue({ dueOffsetDays: -42 }, '2026-12-01', '2026-11-28')).toBe('2026-11-28');
  });
});

describe('startChecklist (FR3-CHK-3, R3-CHK-2)', () => {
  it('writes the kept items as unassigned tasks titled by ID, linked to the checklist', () => {
    const start = startChecklist(template(), {
      checklistId: 'c1',
      removed: new Set(['checklist_item.expecting.plan_route']),
      today: '2026-11-28',
      dueMonth: '2027-04',
    });
    expect(start.checklist).toEqual({
      template_id: 'checklist.expecting.hospital_bag',
      anchor_date: '2027-04-01',
    });
    expect(start.tasks).toEqual([
      {
        title: null,
        template_item_id: 'checklist_item.expecting.pack_parent_bag',
        due_date: '2027-02-18',
        assignee_user_id: null,
        shared: false,
        source_kind: 'source.checklist',
        source_id: 'c1',
      },
      expect.objectContaining({
        template_item_id: 'checklist_item.expecting.pack_birth_preferences',
        due_date: null,
      }),
    ]);
    expect(start.itemsCount).toBe(2);
    expect(start.removedCount).toBe(1);
  });

  it('stores today as the anchor when an expecting household has no due month', () => {
    const start = startChecklist(template(), {
      checklistId: 'c1',
      removed: new Set(),
      today: '2026-11-28',
      dueMonth: null,
    });
    expect(start.checklist.anchor_date).toBe('2026-11-28');
    expect(start.tasks.every((task) => task.due_date === null)).toBe(true);
  });

  it('never dates a health item from the shipped templates', () => {
    const firstWeeks = starterTemplate('checklist.newborn.first_weeks', 'GB')!;
    const start = startChecklist(firstWeeks, {
      checklistId: 'c1',
      removed: new Set(),
      today: '2026-11-28',
      dueMonth: null,
    });
    firstWeeks.items.forEach((item, i) => {
      if (item.review?.includes('health')) expect(start.tasks[i]!.due_date).toBeNull();
    });
    // A GB household never gets a US-only item (R3-CHK-1).
    expect(start.tasks.map((task) => task.template_item_id)).not.toContain(
      'checklist_item.newborn.check_ssn_card',
    );
  });
});

describe('householdStage (D-6)', () => {
  it('is the youngest child, expecting first, with the earliest due month', () => {
    expect(
      householdStage([
        { ageBand: 'adult', dueMonth: null },
        { ageBand: 'toddler', dueMonth: null },
        { ageBand: 'expecting', dueMonth: '2027-05' },
        { ageBand: 'expecting', dueMonth: '2027-04' },
      ]),
    ).toEqual({ stage: 'expecting', dueMonth: '2027-04' });
    expect(
      householdStage([
        { ageBand: 'infant_6_12m', dueMonth: null },
        { ageBand: 'infant_0_6m', dueMonth: null },
      ]),
    ).toEqual({ stage: 'infant_0_6m', dueMonth: null });
    expect(householdStage([{ ageBand: 'adult', dueMonth: null }])).toBeNull();
  });
});
