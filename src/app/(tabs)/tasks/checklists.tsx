import { router, useLocalSearchParams } from 'expo-router';

import { householdTimeZone } from '@/features/calendar/agenda';
import { StarterChecklistsScreen } from '@/features/checklists/starter-checklists-screen';
import { useHousehold } from '@/features/household/membership';

/** S-47 starter checklists, opened from the Tasks tab's header (FR3-CHK-1). Starting opens S-48. */
export default function StarterChecklistsRoute() {
  const { template } = useLocalSearchParams<{ template?: string }>();
  const { state } = useHousehold();
  if (state.status !== 'member') return null;
  const { membership } = state;
  const back = () => (router.canGoBack() ? router.back() : router.replace('/tasks'));
  return (
    <StarterChecklistsScreen
      household={{
        id: membership.householdId,
        region: membership.region,
        locale: membership.locale,
        timeZone: householdTimeZone(membership.timezone),
      }}
      isParent={membership.role === 'parent'}
      initialTemplateId={template}
      onBack={back}
      onStarted={(id) => router.replace({ pathname: '/tasks/checklist/[id]', params: { id } })}
      onOpenChecklist={(id) => router.push({ pathname: '/tasks/checklist/[id]', params: { id } })}
    />
  );
}
