import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { AddEventButton } from '@/features/calendar/add-event-button';
import { householdTimeZone } from '@/features/calendar/agenda';
import { AgendaScreen } from '@/features/calendar/agenda-screen';
import { HouseholdBusyDays } from '@/features/calendar/busy-days';
import { useEventEditor } from '@/features/calendar/use-event-editor';
import { useAuth } from '@/features/auth/session';
import { useHousehold, type Membership } from '@/features/household/membership';

export default function CalendarRoute() {
  const { state } = useHousehold();
  if (state.status !== 'member') return null;
  return <Calendar membership={state.membership} />;
}

function Calendar({ membership }: { membership: Membership }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const userId = auth.status === 'signedIn' ? auth.session.user.id : null;
  const editor = useEventEditor({
    mode: 'add',
    householdId: membership.householdId,
    locale: membership.locale,
    timeZone: householdTimeZone(membership.timezone),
    userId,
    isParent: membership.role === 'parent',
  });
  return (
    <HouseholdBusyDays membership={membership} userId={userId}>
      <AgendaScreen
        household={{
          id: membership.householdId,
          locale: membership.locale,
          weekStart: membership.weekStart === 1 ? 1 : 7,
          timezone: membership.timezone ?? null,
        }}
        userId={userId}
        // A day's meals row opens that day in the Plan tab (FR2-CAL-5).
        onOpenMeals={(date) => router.navigate({ pathname: '/plan', params: { date } })}
        // A day's tasks row opens that day in the Tasks tab (FR3-LINK-7).
        onOpenTasks={(date) => router.navigate({ pathname: '/tasks', params: { date } })}
        onOpen={(item) =>
          router.push({
            pathname: '/calendar/[id]',
            params: { id: item.event.id, date: item.occurrence.originalDate },
          })
        }
        footer={<AddEventButton label={t('calendar.add')} onPress={editor.open} />}
        headerActions={[
          {
            label: t('calendarSettings.title'),
            icon: 'settings',
            onPress: () => router.push('/calendar/settings'),
            testID: 'calendar-open-settings-screen',
          },
        ]}
      />
      {editor.sheet}
    </HouseholdBusyDays>
  );
}
