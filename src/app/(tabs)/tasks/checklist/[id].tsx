import { router, useLocalSearchParams } from 'expo-router';

import { useAuth } from '@/features/auth/session';
import { householdTimeZone } from '@/features/calendar/agenda';
import { ChecklistScreen } from '@/features/checklists/checklist-screen';
import { useTaskTemplatePremium } from '@/features/checklists/premium';
import { useHousehold } from '@/features/household/membership';
import { useEntitlement } from '@/features/subscription/entitlement';

/** S-48 a started checklist, opened from S-47 or after starting one (FR3-CHK-6). */
export default function ChecklistRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { state } = useHousehold();
  const auth = useAuth();
  const { isPremium } = useEntitlement();
  const premium = useTaskTemplatePremium();
  if (state.status !== 'member') return null;
  const { membership } = state;
  return (
    <ChecklistScreen
      checklistId={id}
      household={{
        id: membership.householdId,
        locale: membership.locale,
        timeZone: householdTimeZone(membership.timezone),
      }}
      isParent={membership.role === 'parent'}
      isPremium={isPremium}
      onPremiumRequired={premium}
      userId={auth.status === 'signedIn' ? auth.session.user.id : null}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/tasks'))}
      onOpenTask={(taskId) => router.push({ pathname: '/tasks/[id]', params: { id: taskId } })}
    />
  );
}
