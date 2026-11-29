import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/features/auth/session';
import { householdTimeZone } from '@/features/calendar/agenda';
import { ChecklistSuggestion } from '@/features/checklists/checklist-suggestion';
import { useHousehold, type Membership } from '@/features/household/membership';
import { isPlanDate } from '@/features/planner/week';
import { useEntitlement } from '@/features/subscription/entitlement';
import { AddTaskButton } from '@/features/tasks/add-task-button';
import { TasksScreen } from '@/features/tasks/tasks-screen';
import { useTaskEditor } from '@/features/tasks/use-task-editor';

export default function TasksRoute() {
  const { state } = useHousehold();
  if (state.status !== 'member') return null;
  return <Tasks membership={state.membership} />;
}

function Tasks({ membership }: { membership: Membership }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const userId = auth.status === 'signedIn' ? auth.session.user.id : null;
  const { isPremium } = useEntitlement();
  // The Calendar tab's tasks row opens a day here (FR3-LINK-7).
  const { date } = useLocalSearchParams<{ date?: string }>();
  const editor = useTaskEditor({
    householdId: membership.householdId,
    locale: membership.locale,
    timeZone: householdTimeZone(membership.timezone),
    userId,
    isParent: membership.role === 'parent',
  });
  return (
    <>
      <TasksScreen
        household={{
          id: membership.householdId,
          locale: membership.locale,
          timezone: membership.timezone ?? null,
          weekStart: membership.weekStart === 1 ? 1 : 7,
        }}
        userId={userId}
        isParent={membership.role === 'parent'}
        isPremium={isPremium}
        day={isPlanDate(date) ? date : null}
        onClearDay={() => router.setParams({ date: undefined })}
        onOpen={(id) => router.push({ pathname: '/tasks/[id]', params: { id } })}
        // S-49 and S-47, for parents (FR3-LOAD-1, FR3-CHK-3).
        headerActions={
          membership.role === 'parent'
            ? [
                {
                  icon: 'people',
                  label: t('tasks.load.title'),
                  onPress: () => router.push('/tasks/load'),
                  testID: 'tasks-load',
                },
                {
                  label: t('checklists.open'),
                  onPress: () => router.push('/tasks/checklists'),
                  testID: 'tasks-checklists',
                },
              ]
            : undefined
        }
        suggestion={
          membership.role === 'parent' ? (
            <ChecklistSuggestion
              household={{ id: membership.householdId, region: membership.region }}
              onOpen={(template) =>
                router.push({ pathname: '/tasks/checklists', params: { template } })
              }
            />
          ) : null
        }
        footer={<AddTaskButton label={t('tasks.add')} onPress={() => editor.open()} />}
      />
      {editor.sheet}
    </>
  );
}
