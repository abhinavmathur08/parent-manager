import { newTaskDraft, prefilledDraft, taskValues } from '@/features/tasks/editor';
import { documentTaskPrefill } from '@/features/tasks/from-document';
import { sourceHref } from '@/features/tasks/source-routes';
import { sourceState } from '@/features/tasks/sources';

const zone = 'America/New_York';

describe('tasks from documents (FR3-LINK-4, SR2-L4)', () => {
  it('never writes the document title or category to the task', () => {
    const document = {
      id: 'd1',
      household_id: 'hh',
      title: 'Passport, Maya',
      category: 'doc.passport',
      person_id: 'p1',
      expires_on: '2027-03-01',
    };
    const draft = prefilledDraft(
      newTaskDraft(new Date('2026-11-18T17:00:00Z'), zone, 'me', true),
      documentTaskPrefill(document, 'Renew a document', '2026-11-18'),
    );
    const values = taskValues(draft, zone, 'me');
    const written = JSON.stringify(values);
    expect(written).not.toMatch(/Passport|Maya|doc\.passport|p1/);
    expect(values).toMatchObject({
      title: 'Renew a document',
      due_date: '2027-01-30',
      source_kind: 'source.document',
      source_id: 'd1',
      notes: null,
    });
  });

  it('is due 30 days before the expiry, or today once that has passed (decided 2026-11-28)', () => {
    const today = '2026-11-28';
    expect(documentTaskPrefill({ id: 'd1', expires_on: '2027-03-01' }, 'Renew', today).date).toBe(
      '2027-01-30',
    );
    expect(documentTaskPrefill({ id: 'd1', expires_on: '2026-12-10' }, 'Renew', today).date).toBe(
      today,
    );
    expect(documentTaskPrefill({ id: 'd1', expires_on: '2026-11-01' }, 'Renew', today).date).toBe(
      today,
    );
    expect(documentTaskPrefill({ id: 'd1', expires_on: null }, 'Renew', today).date).toBeNull();
  });

  it('opens the source through the vault (the viewer route sits behind VaultGate)', () => {
    const row = {
      id: 'd1',
      household_id: 'hh',
      version: 1,
      created_at: null,
      updated_at: null,
      deleted_at: null,
    };
    expect(sourceHref('source.document', row)).toEqual({
      pathname: '/household/documents/[id]',
      params: { id: 'd1' },
    });
  });

  it("shows a helper who can't see the document only its kind (R3-ACC-2)", () => {
    expect(sourceState('source.document', undefined, { isParent: false })).toBe('hidden');
    expect(sourceState('source.document', { deleted_at: null }, { isParent: false })).toBe('open');
  });
});
