import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { CheckboxRow } from '@/components/checkbox-row';
import { EmptyState } from '@/components/empty-state';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { SectionHeader } from '@/components/section-header';
import { Text } from '@/components/text';
import { todayIn } from '@/features/planner/week';
import { useTaskRows } from '@/features/tasks/data';
import { dayLabel } from '@/features/tasks/labels';
import { useTheme } from '@/hooks/use-theme';
import type { Region } from '@/i18n';

import { useChecklists } from './data';
import { checklistProgress, checklistTasks, checklistTitle } from './progress';
import { SavedTemplatesSection } from './saved-templates-section';
import { useHouseholdStage } from './stage';
import { checklistAnchor, suggestedDue } from './start';
import { starterTemplate, templatesForRegion, type StarterTemplate } from './templates';
import { useStartChecklist } from './use-start-checklist';

export type StarterChecklistsScreenProps = {
  household: { id: string; region: Region; locale: string; timeZone: string };
  /** Only parents start checklists (spec section 2, T11). */
  isParent: boolean;
  onBack: () => void;
  /** After starting, with the new checklist's ID. */
  onStarted: (checklistId: string) => void;
  /** Opens a started checklist (S-48). */
  onOpenChecklist: (checklistId: string) => void;
  /** Saved templates are Premium (K-03, FR3-CHK-7). */
  isPremium: boolean;
  /** Opens the Premium sheet for a free household (M-05 sets its trigger). */
  onPremiumRequired: () => void;
  /** Opens straight on this template's preview, as from the Tasks tab's suggestion. */
  initialTemplateId?: string;
};

/** The last part of a template ID, for test IDs: `checklist.newborn.first_weeks` is `first_weeks`. */
const shortId = (id: string) => id.slice(id.lastIndexOf('.') + 1);

/**
 * S-47 Starter checklists (FR3-CHK-1, FR3-CHK-3): every template offered in the household's
 * region, the stage's first. Opening one shows its items ticked; the parent unticks any, then
 * starts it, which makes the kept items unassigned tasks with suggested dates (FR3-CHK-4). It
 * works offline, since the templates ship in the app (NFR3-OFF-1).
 */
export function StarterChecklistsScreen({
  household,
  isParent,
  onBack,
  onStarted,
  onOpenChecklist,
  initialTemplateId,
  isPremium,
  onPremiumRequired,
}: StarterChecklistsScreenProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { stage } = useHouseholdStage(household.id);
  const start = useStartChecklist();
  const { checklists } = useChecklists();
  const { tasks } = useTaskRows();
  const [previewing, setPreviewing] = useState<StarterTemplate | null>(() =>
    initialTemplateId ? (starterTemplate(initialTemplateId, household.region) ?? null) : null,
  );
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const today = todayIn(household.timeZone);
  const dueMonth = stage?.dueMonth ?? null;

  if (!isParent) {
    return (
      <Screen title={t('checklists.title')} onBack={onBack} testID="checklists-screen">
        <EmptyState
          icon="tasks"
          message={t('checklists.parentsOnly')}
          testID="checklists-parents"
        />
      </Screen>
    );
  }

  if (previewing) {
    const anchor = checklistAnchor(previewing, { today, dueMonth });
    const kept = previewing.items.length - removed.size;
    const toggle = (id: string, checked: boolean) =>
      setRemoved((current) => {
        const next = new Set(current);
        if (checked) next.delete(id);
        else next.add(id);
        return next;
      });
    const onStart = async () => {
      setStarting(true);
      setFailed(false);
      try {
        onStarted(await start(previewing, { removed, today, dueMonth }));
      } catch {
        setFailed(true);
        setStarting(false);
      }
    };
    return (
      <Screen
        title={t(previewing.id)}
        onBack={() => setPreviewing(null)}
        testID="checklist-preview"
      >
        <Text variant="body" color="textSecondary">
          {t('checklists.preview.hint')}
        </Text>
        {anchor === null ? (
          <Text variant="body" color="textSecondary" testID="checklist-preview-no-due-month">
            {t('checklists.preview.noDueMonth')}
          </Text>
        ) : null}
        <View>
          {previewing.items.map((item, i) => {
            const due = suggestedDue(item, anchor, today);
            return (
              <CheckboxRow
                key={item.id}
                label={t(item.id)}
                detail={due ? dayLabel(due, today, household.locale) : t('tasks.groups.anytime')}
                checked={!removed.has(item.id)}
                onToggle={(checked) => toggle(item.id, checked)}
                testID={`checklist-item-${i}`}
              />
            );
          })}
        </View>
        {failed ? (
          <Text variant="body" color="error" testID="checklist-start-failed">
            {t('checklists.preview.failed')}
          </Text>
        ) : null}
        <Button
          label={t('checklists.preview.start', { count: kept })}
          onPress={() => void onStart()}
          disabled={kept === 0}
          loading={starting}
          fullWidth
          testID="checklist-start"
        />
      </Screen>
    );
  }

  const all = templatesForRegion(household.region);
  const suggested = stage ? all.filter((template) => template.stage === stage.stage) : [];
  const others = all.filter((template) => !suggested.includes(template));
  const row = (template: StarterTemplate) => (
    <ListRow
      key={template.id}
      title={t(template.id)}
      subtitle={t('checklists.items', { count: template.items.length })}
      variant="navigation"
      onPress={() => {
        setRemoved(new Set());
        setPreviewing(template);
      }}
      testID={`checklists-template-${shortId(template.id)}`}
    />
  );

  return (
    <Screen title={t('checklists.title')} onBack={onBack} testID="checklists-screen">
      <View style={{ gap: theme.space[2] }}>
        {checklists.length ? (
          <View testID="checklists-started">
            <SectionHeader title={t('checklists.started')} />
            {checklists.map((checklist, i) => {
              const progress = checklistProgress(checklistTasks(tasks, checklist.id));
              return (
                <ListRow
                  key={checklist.id}
                  title={checklistTitle(checklist, t)}
                  subtitle={t('checklists.progress', progress)}
                  variant="navigation"
                  onPress={() => onOpenChecklist(checklist.id)}
                  testID={`checklists-started-${i}`}
                />
              );
            })}
          </View>
        ) : null}
        {suggested.length ? (
          <View testID="checklists-suggested">
            <SectionHeader title={t('checklists.suggested')} />
            {suggested.map(row)}
          </View>
        ) : null}
        <View testID="checklists-all">
          <SectionHeader title={t(suggested.length ? 'checklists.more' : 'checklists.all')} />
          {others.map(row)}
        </View>
        <SavedTemplatesSection
          household={household}
          isPremium={isPremium}
          tasks={tasks}
          onStarted={onStarted}
          onPremiumRequired={onPremiumRequired}
        />
      </View>
    </Screen>
  );
}
