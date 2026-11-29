import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { SegmentedControl } from '@/components/segmented-control';
import { Text } from '@/components/text';
import { householdTimeZone } from '@/features/calendar/agenda';
import { useCalendarMembers } from '@/features/calendar/use-members';
import { toDate, type WeekStart } from '@/features/planner/week';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, formatList, formatNumber } from '@/i18n/format';
import { track } from '@/lib/analytics';

import { useTaskRows } from './data';
import { taskTitle } from './labels';
import { useTaskLimits } from './limits';
import { buildLoad, buildTrends } from './load';

export type LoadScreenProps = {
  household: { id: string; locale: string; timezone: string | null; weekStart: WeekStart };
  userId: string | null;
  isPremium: boolean;
  onBack: () => void;
  /** Opens the Premium sheet for trends (trigger `task_insights`, FR3-PAY-1, FR3-LOAD-2). */
  onPremium?: (trigger: 'task_insights') => void;
};

type Range = 'week' | 'trends';

/**
 * S-49 Who's carrying what (FR3-LOAD-1 to FR3-LOAD-3, D-28), for parents. This week's and last
 * week's counts for each parent, and each helper on Premium, are free; trends over the last
 * weeks are Premium. It only states counts, as text (NFR3-A11Y-2): members keep the household's
 * order, and nothing ranks, scores, colors a member as behind or awards anything.
 */
export function LoadScreen({ household, userId, isPremium, onBack, onPremium }: LoadScreenProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { locale, weekStart } = household;
  const timeZone = householdTimeZone(household.timezone);
  const { tasks, occurrences } = useTaskRows();
  const { trendWeeks } = useTaskLimits();
  const members = useCalendarMembers(household.id).filter(
    (member) => member.role === 'parent' || isPremium,
  );
  const [range, setRange] = useState<Range>('week');
  const ids = members.map((member) => member.userId);
  const now = new Date();
  const load = buildLoad(tasks, occurrences, ids, { timeZone, weekStart, now });
  const trends =
    range === 'trends' && isPremium
      ? buildTrends(tasks, occurrences, ids, { timeZone, weekStart, now, weeks: trendWeeks })
      : null;
  const number = (n: number) => formatNumber(n, locale);
  const nameOf = (id: string) =>
    id === userId
      ? t('tasks.detail.you')
      : (members.find((m) => m.userId === id)?.displayName ?? t('tasks.assignee.member'));

  useFocusEffect(
    useCallback(() => {
      track('load_view_viewed', { range });
    }, [range]),
  );

  return (
    <Screen title={t('tasks.load.title')} onBack={onBack} hasTabBar testID="load-screen">
      <Text color="textSecondary">{t('tasks.load.intro')}</Text>
      <SegmentedControl
        options={[
          { value: 'week', label: t('tasks.load.ranges.week') },
          { value: 'trends', label: t('tasks.load.ranges.trends') },
        ]}
        value={range}
        onChange={setRange}
        accessibilityLabel={t('tasks.load.ranges.label')}
        testID="load-range"
      />

      {range === 'week' ? (
        <View style={{ gap: theme.space[3] }}>
          <ListRow
            title={t('tasks.load.unassigned')}
            variant="value"
            value={number(load.unassigned)}
            testID="load-unassigned"
          />
          {load.members.map((member, i) => (
            <Card key={member.userId} testID={`load-member-${i}`}>
              <View style={{ gap: theme.space[1] }}>
                <Text variant="bodyStrong" accessibilityRole="header">
                  {nameOf(member.userId)}
                </Text>
                <ListRow
                  title={t('tasks.load.open')}
                  variant="value"
                  value={number(member.open)}
                  testID={`load-member-${i}-open`}
                />
                <ListRow
                  title={t('tasks.load.overdue')}
                  variant="value"
                  value={number(member.overdue)}
                  testID={`load-member-${i}-overdue`}
                />
                <ListRow
                  title={t('tasks.load.doneThisWeek')}
                  variant="value"
                  value={number(member.doneThisWeek)}
                  testID={`load-member-${i}-this-week`}
                />
                <ListRow
                  title={t('tasks.load.doneLastWeek')}
                  variant="value"
                  value={number(member.doneLastWeek)}
                  testID={`load-member-${i}-last-week`}
                />
              </View>
            </Card>
          ))}
        </View>
      ) : trends ? (
        <View style={{ gap: theme.space[3] }}>
          <Text color="textSecondary">
            {t('tasks.load.trendsIntro', { count: trendWeeks, formatted: number(trendWeeks) })}
          </Text>
          {trends.members.map((member, i) => (
            <Card key={member.userId} testID={`load-trend-${i}`}>
              <View style={{ gap: theme.space[1] }}>
                <Text variant="bodyStrong" accessibilityRole="header">
                  {nameOf(member.userId)}
                </Text>
                {trends.weeks.map((week, w) => (
                  <ListRow
                    key={week}
                    title={t('tasks.load.weekOf', {
                      date: formatDate(toDate(week), locale, {
                        month: 'short',
                        day: 'numeric',
                        timeZone: 'UTC',
                      }),
                    })}
                    variant="value"
                    value={number(member.done[w])}
                    testID={`load-trend-${i}-week-${w}`}
                  />
                ))}
                <Text color="textSecondary" testID={`load-trend-${i}-chores`}>
                  {member.chores.length
                    ? t('tasks.load.chores', {
                        chores: formatList(
                          member.chores.map(({ taskId, count }) => {
                            const task = tasks.find((row) => row.id === taskId);
                            return t('tasks.load.choreCount', {
                              title: task ? taskTitle(task, t) : t('tasks.untitled'),
                              count,
                              formatted: number(count),
                            });
                          }),
                          locale,
                        ),
                      })
                    : t('tasks.load.noChores')}
                </Text>
              </View>
            </Card>
          ))}
        </View>
      ) : (
        <Card testID="load-trends-premium">
          <View style={{ gap: theme.space[2] }}>
            <Text>
              {t('tasks.load.trendsPremium', { count: trendWeeks, formatted: number(trendWeeks) })}
            </Text>
            {onPremium ? (
              <Button
                variant="secondary"
                label={t('tasks.load.seeTrends')}
                onPress={() => onPremium('task_insights')}
                testID="load-see-trends"
              />
            ) : null}
          </View>
        </Card>
      )}
    </Screen>
  );
}
