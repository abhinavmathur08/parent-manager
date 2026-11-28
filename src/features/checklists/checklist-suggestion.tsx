import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { ListRow } from '@/components/list-row';
import { Text } from '@/components/text';
import { useTheme } from '@/hooks/use-theme';
import type { Region } from '@/i18n';
import { track } from '@/lib/analytics';
import { useSyncedRows, useSyncWriter } from '@/lib/sync';

import { useChecklists } from './data';
import { useHouseholdStage } from './stage';
import { checklistSuggestions } from './suggestions';
import { CHECKLIST_DISMISSALS, dismissalId, type ChecklistDismissalRow } from './tables';

export type ChecklistSuggestionProps = {
  household: { id: string; region: Region };
  /** Opens a template's preview on S-47. */
  onOpen: (templateId: string) => void;
};

/**
 * The Tasks tab's checklist suggestion for parents (FR3-CHK-2): the stage's starter checklists
 * nobody has started or dismissed. "Not now" dismisses them for the household, synced, so they
 * stay hidden on both parents' devices. Nothing shows until the stage is known.
 */
export function ChecklistSuggestion({ household, onOpen }: ChecklistSuggestionProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const writer = useSyncWriter();
  const { stage } = useHouseholdStage(household.id);
  const { checklists } = useChecklists();
  const dismissals = useSyncedRows<ChecklistDismissalRow>(CHECKLIST_DISMISSALS.name);
  const [failed, setFailed] = useState(false);

  const suggested = useMemo(
    () =>
      checklistSuggestions({
        stage: stage?.stage ?? null,
        region: household.region,
        started: checklists.flatMap((row) => (row.template_id ? [row.template_id] : [])),
        dismissed: dismissals.rows.filter((row) => !row.deleted_at).map((row) => row.template_id),
      }),
    [stage, household.region, checklists, dismissals.rows],
  );
  const shown = !dismissals.loading && suggested.length > 0;
  const key = suggested.map((template) => template.id).join();

  useEffect(() => {
    // No template ID or stage (spec 3.3, AS3-3).
    if (shown) track('checklist_suggested', {});
  }, [shown, key]);

  if (!shown) return null;

  const dismiss = async () => {
    setFailed(false);
    try {
      for (const template of suggested) {
        await writer.insert(CHECKLIST_DISMISSALS.name, dismissalId(household.id, template.id), {
          template_id: template.id,
        });
      }
    } catch {
      setFailed(true);
    }
  };

  return (
    <Card testID="checklist-suggestion">
      <View style={{ gap: theme.space[2] }}>
        <Text variant="body">{t('checklists.suggestion.message')}</Text>
        <View>
          {suggested.map((template, i) => (
            <ListRow
              key={template.id}
              title={t(template.id)}
              subtitle={t('checklists.items', { count: template.items.length })}
              variant="navigation"
              onPress={() => onOpen(template.id)}
              testID={`checklist-suggestion-${i}`}
            />
          ))}
        </View>
        {failed ? (
          <Text variant="body" color="error">
            {t('tasks.failed')}
          </Text>
        ) : null}
        <Button
          label={t('checklists.suggestion.dismiss')}
          variant="ghost"
          onPress={() => void dismiss()}
          testID="checklist-suggestion-dismiss"
        />
      </View>
    </Card>
  );
}
