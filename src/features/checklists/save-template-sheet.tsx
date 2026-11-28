import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { CheckboxRow } from '@/components/checkbox-row';
import { Text } from '@/components/text';
import { TextField } from '@/components/text-field';
import { taskTitle } from '@/features/tasks/labels';
import type { TaskRow } from '@/features/tasks/tables';
import { useTheme } from '@/hooks/use-theme';
import { track } from '@/lib/analytics';

import {
  isPremiumRefusal,
  saveTemplate,
  TEMPLATE_ITEMS_MAX,
  TEMPLATE_NAME_LENGTH,
  templateItemsFromTasks,
} from './saved-templates';

export type SaveTemplateSheetProps = {
  visible: boolean;
  householdId: string;
  timeZone: string;
  /** The tasks to choose from: a checklist's, or the household's open tasks. All start ticked. */
  tasks: readonly TaskRow[];
  /** A suggested name, such as the checklist's. */
  initialName: string;
  onClose: () => void;
  onSaved: () => void;
  /** The server refused it for want of Premium (a lapse since the sheet opened). */
  onPremiumRequired: () => void;
};

/**
 * Save as template (K-03, FR3-CHK-7, Premium): a name and the tasks to keep, saved online with
 * their titles and due offsets from the earliest date. Parents only; the screens offer it only
 * to Premium parents, and the server refuses it otherwise (FR3-PAY-2).
 */
export function SaveTemplateSheet({
  visible,
  householdId,
  timeZone,
  tasks,
  initialName,
  onClose,
  onSaved,
  onPremiumRequired,
}: SaveTemplateSheetProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [name, setName] = useState(initialName);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setName(initialName.slice(0, TEMPLATE_NAME_LENGTH));
    setRemoved(new Set());
    setFailed(false);
  }, [visible, initialName]);

  const kept = tasks.filter((task) => !removed.has(task.id)).slice(0, TEMPLATE_ITEMS_MAX);
  const canSave = name.trim().length > 0 && kept.length > 0 && !saving;

  const save = async () => {
    setSaving(true);
    setFailed(false);
    try {
      const items = templateItemsFromTasks(kept, timeZone);
      await saveTemplate(householdId, name, items);
      // A count only: never the name or titles (spec 3.3).
      track('task_template_saved', { items_count: items.length });
      onSaved();
    } catch (error) {
      if (isPremiumRefusal(error)) onPremiumRequired();
      else setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={t('checklists.save.title')}
      variant="form"
      footer={
        <Button
          label={t('checklists.save.save', { count: kept.length })}
          onPress={() => void save()}
          disabled={!canSave}
          loading={saving}
          fullWidth
          testID="save-template-save"
        />
      }
      testID="save-template-sheet"
    >
      <View style={{ gap: theme.space[3] }}>
        <TextField
          label={t('checklists.save.name')}
          hint={t('checklists.save.hint')}
          value={name}
          onChangeText={setName}
          maxLength={TEMPLATE_NAME_LENGTH}
          testID="save-template-name"
        />
        <View>
          {tasks.map((task, i) => (
            <CheckboxRow
              key={task.id}
              label={taskTitle(task, t)}
              checked={!removed.has(task.id)}
              onToggle={(checked) =>
                setRemoved((current) => {
                  const next = new Set(current);
                  if (checked) next.delete(task.id);
                  else next.add(task.id);
                  return next;
                })
              }
              testID={`save-template-item-${i}`}
            />
          ))}
        </View>
        {failed ? (
          <Text variant="body" color="error" testID="save-template-failed">
            {t('checklists.save.failed')}
          </Text>
        ) : null}
      </View>
    </BottomSheet>
  );
}
