import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';

import { useAuth } from '@/features/auth/session';
import { ListScreen } from '@/features/grocery/list-screen';
import { useHousehold, type Membership } from '@/features/household/membership';
import { useMakeTask } from '@/features/tasks/use-make-task';

export default function ListRoute() {
  const { state } = useHousehold();
  if (state.status !== 'member') return null;
  return <List membership={state.membership} />;
}

function List({ membership }: { membership: Membership }) {
  const auth = useAuth();
  // A task's source chip opens its item here (FR3-LINK-5).
  const { item } = useLocalSearchParams<{ item?: string }>();
  const makeTask = useMakeTask(membership);
  const itemFocused = useCallback(() => router.setParams({ item: undefined }), []);
  return (
    <>
      <ListScreen
        household={{
          id: membership.householdId,
          locale: membership.locale,
          region: membership.region,
          unitSystem: membership.unitSystem,
          weekStart: membership.weekStart === 1 ? 1 : 7,
          timezone: membership.timezone ?? null,
          canRegenerate: membership.role !== 'caregiver',
          userId: auth.status === 'signedIn' ? auth.session.user.id : null,
        }}
        focusItemId={item ?? null}
        onItemFocused={itemFocused}
        onMakeTask={(prefill) => makeTask.open(prefill, { afterSheet: true })}
      />
      {makeTask.sheet}
    </>
  );
}
