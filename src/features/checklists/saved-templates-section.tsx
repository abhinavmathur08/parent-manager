import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { ListRow } from '@/components/list-row';
import { SectionHeader } from '@/components/section-header';
import { Text } from '@/components/text';
import { addDays, todayIn } from '@/features/planner/week';
import { dayLabel } from '@/features/tasks/labels';
import type { TaskRow } from '@/features/tasks/tables';

import type { SavedTemplate } from './saved-templates';
import { SaveTemplateSheet } from './save-template-sheet';
import { useApplySavedTemplate, useSavedTemplates } from './use-saved-templates';

export type SavedTemplatesSectionProps = {
  household: { id: string; locale: string; timeZone: string };
  isPremium: boolean;
  /** The household's live tasks, to save a selection as a template. */
  tasks: readonly TaskRow[];
  onStarted: (checklistId: string) => void;
  /** Opens the Premium sheet for a free household (M-05 sets its trigger). */
  onPremiumRequired: () => void;
};

/**
 * S-47's saved templates (K-03, FR3-CHK-7, Premium): the household's own templates, each applied
 * as a new checklist with offsets from today, and "save tasks as a template" for any selection of
 * open tasks. A free household sees one row that opens the Premium sheet; the server refuses a
 * template on Free anyway (FR3-PAY-2). Templates are read online.
 */
export function SavedTemplatesSection({
  household,
  isPremium,
  tasks,
  onStarted,
  onPremiumRequired,
}: SavedTemplatesSectionProps) {
  const { t } = useTranslation();
  const { templates, reload } = useSavedTemplates(household.id, isPremium);
  const apply = useApplySavedTemplate();
  const [previewing, setPreviewing] = useState<SavedTemplate | null>(null);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const today = todayIn(household.timeZone);
  const open = tasks.filter((task) => !task.done);

  if (!isPremium) {
    return (
      <View testID="checklists-saved">
        <SectionHeader title={t('checklists.saved.title')} />
        <ListRow
          title={t('checklists.saved.premium')}
          subtitle={t('checklists.saved.premiumHint')}
          variant="navigation"
          onPress={onPremiumRequired}
          testID="checklists-saved-premium"
        />
      </View>
    );
  }

  const start = async (template: SavedTemplate) => {
    setStarting(true);
    setFailed(false);
    try {
      const id = await apply(template, today);
      setPreviewing(null);
      onStarted(id);
    } catch {
      setFailed(true);
    } finally {
      setStarting(false);
    }
  };

  return (
    <View testID="checklists-saved">
      <SectionHeader title={t('checklists.saved.title')} />
      {templates.map((template, i) => (
        <ListRow
          key={template.id}
          title={template.name}
          subtitle={t('checklists.items', { count: template.items.length })}
          variant="navigation"
          onPress={() => setPreviewing(template)}
          testID={`checklists-saved-${i}`}
        />
      ))}
      {open.length ? (
        <ListRow
          title={t('checklists.saved.fromTasks')}
          variant="navigation"
          onPress={() => setSaving(true)}
          testID="checklists-saved-from-tasks"
        />
      ) : null}

      <BottomSheet
        visible={previewing !== null}
        onClose={() => setPreviewing(null)}
        title={previewing?.name ?? ''}
        footer={
          <Button
            label={t('checklists.preview.start', { count: previewing?.items.length ?? 0 })}
            onPress={() => previewing && void start(previewing)}
            loading={starting}
            fullWidth
            testID="saved-template-start"
          />
        }
        testID="saved-template-preview"
      >
        <View>
          {previewing?.items.map((item) => (
            <ListRow
              key={item.position}
              title={item.title ?? (item.template_item_id ? t(item.template_item_id) : '')}
              variant="value"
              value={
                item.due_offset_days === null
                  ? t('tasks.groups.anytime')
                  : dayLabel(addDays(today, item.due_offset_days), today, household.locale)
              }
              testID={`saved-template-item-${item.position}`}
            />
          ))}
          {failed ? (
            <Text variant="body" color="error">
              {t('checklists.preview.failed')}
            </Text>
          ) : null}
        </View>
      </BottomSheet>

      {saving ? (
        <SaveTemplateSheet
          visible
          householdId={household.id}
          timeZone={household.timeZone}
          tasks={open}
          initialName=""
          onClose={() => setSaving(false)}
          onSaved={() => {
            setSaving(false);
            reload();
          }}
          onPremiumRequired={() => {
            setSaving(false);
            onPremiumRequired();
          }}
        />
      ) : null}
    </View>
  );
}
