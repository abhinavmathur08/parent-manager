import { router } from 'expo-router';

import { useAuth } from '@/features/auth/session';
import { useHousehold } from '@/features/household/membership';
import { useEntitlement } from '@/features/subscription/entitlement';
import { LoadScreen } from '@/features/tasks/load-screen';

/** S-49 Who's carrying what, from the Tasks tab's header. Parents only (FR3-LOAD-1). */
export default function LoadRoute() {
  const { state } = useHousehold();
  const auth = useAuth();
  const { isPremium } = useEntitlement();
  if (state.status !== 'member' || state.membership.role !== 'parent') return null;
  const { membership } = state;
  return (
    <LoadScreen
      household={{
        id: membership.householdId,
        locale: membership.locale,
        timezone: membership.timezone ?? null,
        weekStart: membership.weekStart === 1 ? 1 : 7,
      }}
      userId={auth.status === 'signedIn' ? auth.session.user.id : null}
      isPremium={isPremium}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/tasks'))}
    />
  );
}
