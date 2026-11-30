import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { Member } from '@/features/household/members';
import { AssignSheet } from '@/features/tasks/assign-sheet';
import { newTaskDraft, type TaskDraft } from '@/features/tasks/editor';
import { isPrivateSource, privateSourceNoteShown } from '@/features/tasks/private-source';

// SR3-L1 (#412), FR3-LINK-2, FR3-LINK-3, R3-ACC-2: a task titled from a private event notes it
// wherever the parent puts it in front of a helper, not only when shared.

const members: Member[] = [
  { userId: 'me', role: 'parent', joinedAt: '', displayName: 'Sam' },
  { userId: 'partner', role: 'parent', joinedAt: '', displayName: 'Alex' },
  { userId: 'nanny', role: 'caregiver', joinedAt: '', displayName: 'Jo' },
  { userId: 'gran', role: 'family', joinedAt: '', displayName: 'Pat' },
];

const draft = (extra: Partial<TaskDraft>): TaskDraft => ({
  ...newTaskDraft(new Date('2026-11-29T12:00:00Z'), 'America/New_York', 'me', true),
  title: 'Prepare for the appointment',
  privateSource: true,
  ...extra,
});

describe('privateSourceNoteShown', () => {
  it('notes a shared task or one assigned to a helper', () => {
    expect(privateSourceNoteShown(draft({ shared: true }), members)).toBe(true);
    expect(privateSourceNoteShown(draft({ assigneeUserId: 'nanny' }), members)).toBe(true);
    expect(privateSourceNoteShown(draft({ assigneeUserId: 'gran' }), members)).toBe(true);
  });

  it("doesn't note a task only parents see", () => {
    expect(privateSourceNoteShown(draft({}), members)).toBe(false);
    expect(privateSourceNoteShown(draft({ assigneeUserId: 'partner' }), members)).toBe(false);
    expect(privateSourceNoteShown(draft({ assigneeUserId: 'me' }), members)).toBe(false);
  });

  it("doesn't note a title from a shared source", () => {
    expect(privateSourceNoteShown(draft({ privateSource: false, shared: true }), members)).toBe(
      false,
    );
    expect(
      privateSourceNoteShown(draft({ privateSource: false, assigneeUserId: 'nanny' }), members),
    ).toBe(false);
  });

  it('notes a chore a helper takes turns at, and goes by the rotation, not the assignee', () => {
    expect(
      privateSourceNoteShown(
        draft({ repeatMode: 'after_done', rotation: ['me', 'nanny'], assigneeUserId: null }),
        members,
      ),
    ).toBe(true);
    expect(
      privateSourceNoteShown(
        draft({ repeatMode: 'after_done', rotation: ['me', 'partner'], assigneeUserId: 'nanny' }),
        members,
      ),
    ).toBe(false);
  });
});

describe('isPrivateSource', () => {
  const ids = new Set(['private-event']);
  it('is true only for a task made from an event on the private list', () => {
    expect(isPrivateSource({ source_kind: 'source.event', source_id: 'private-event' }, ids)).toBe(
      true,
    );
    expect(isPrivateSource({ source_kind: 'source.event', source_id: 'shared-event' }, ids)).toBe(
      false,
    );
    expect(
      isPrivateSource({ source_kind: 'source.plan_entry', source_id: 'private-event' }, ids),
    ).toBe(false);
    expect(isPrivateSource({ source_kind: null, source_id: null }, ids)).toBe(false);
  });
});

describe('AssignSheet (FR3-TASK-5)', () => {
  const metrics = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 47, left: 0, right: 0, bottom: 34 },
  };
  const show = (privateSource: boolean, assignable: Member[]) =>
    render(
      <SafeAreaProvider initialMetrics={metrics}>
        <AssignSheet
          visible
          current={null}
          userId="me"
          assignable={assignable}
          onPick={() => undefined}
          onClose={() => undefined}
          privateSource={privateSource}
        />
      </SafeAreaProvider>,
    );

  it('notes a private-event title when a helper is offered', async () => {
    await show(true, members.slice(1));
    expect(screen.getByTestId('task-assign-private-source')).toHaveTextContent(/private event/);
  });

  it('says nothing when only parents are offered, or the source is shared', async () => {
    await show(true, members.slice(1, 2));
    expect(screen.queryByTestId('task-assign-private-source')).toBeNull();
    screen.unmount();
    await show(false, members.slice(1));
    expect(screen.queryByTestId('task-assign-private-source')).toBeNull();
  });
});
