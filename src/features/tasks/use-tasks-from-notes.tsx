import { randomUUID } from 'expo-crypto';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { CheckboxRow } from '@/components/checkbox-row';
import { Text } from '@/components/text';
import { useAuth } from '@/features/auth/session';
import { householdTimeZone } from '@/features/calendar/agenda';
import type { Membership } from '@/features/household/membership';
import { useTheme } from '@/hooks/use-theme';
import { track } from '@/lib/analytics';
import { useSyncWriter } from '@/lib/sync';

import { newTaskDraft, prefilledDraft, taskValues } from './editor';
import { noteLines, prepDate, type NotesInput } from './from-notes';
import { TASKS } from './tables';

/**
 * S-50, tasks from preparation notes (FR3-LINK-3): each non-empty line of an event's notes as a
 * ticked row; the member unticks any and saves, and each kept line becomes a task due the day
 * before the event, linked to it. Routes mount it and pass `open` to event detail.
 */
export function useTasksFromNotes(membership: Membership) {
  const { t } = useTranslation();
  const theme = useTheme();
  const auth = useAuth();
  const writer = useSyncWriter();
  const userId = auth.status === 'signedIn' ? auth.session.user.id : null;
  const isParent = membership.role === 'parent';
  const timeZone = householdTimeZone(membership.timezone);
  const [input, setInput] = useState<NotesInput | null>(null);
  const [kept, setKept] = useState<boolean[]>([]);
  const [saving, setSaving] = useState(false);
  const lines = noteLines(input?.notes);

  const open = (next: NotesInput) => {
    setInput(next);
    setKept(noteLines(next.notes).map(() => true));
  };
  const close = () => setInput(null);

  const save = async () => {
    if (!input || saving) return;
    setSaving(true);
    const titles = lines.filter((_, i) => kept[i]);
    try {
      for (const title of titles) {
        const draft = prefilledDraft(newTaskDraft(new Date(), timeZone, userId, isParent), {
          title,
          date: prepDate(input.eventDay),
          source: { kind: 'source.event', id: input.eventId },
          privateSource: input.privateSource,
        });
        await writer.insert(TASKS.name, randomUUID(), taskValues(draft, timeZone, userId));
        // Fixed values only: never the line's text (NFR3-SEC-2).
        track('task_created', {
          source: 'event',
          has_due: true,
          has_time: false,
          assignee_role: draft.assigneeUserId ? 'self' : 'none',
          shared: draft.shared,
          repeats: false,
          reminder: false,
        });
      }
      track('tasks_from_notes_created', { lines_count: lines.length, kept_count: titles.length });
      close();
    } catch {
      Alert.alert(t('tasks.editor.failed'));
    } finally {
      setSaving(false);
    }
  };

  const count = kept.filter(Boolean).length;
  const sheet = (
    <BottomSheet
      visible={input !== null}
      onClose={close}
      title={t('tasks.fromNotes.title')}
      testID="tasks-from-notes"
      footer={
        <Button
          label={t('tasks.fromNotes.save', { count })}
          onPress={() => void save()}
          disabled={count === 0 || saving}
          fullWidth
          testID="tasks-from-notes-save"
        />
      }
    >
      <View style={{ gap: theme.space[2] }}>
        <Text color="textSecondary">{t('tasks.fromNotes.hint')}</Text>
        {isParent && input?.privateSource ? (
          // A private event's notes become task titles; sharing or assigning one shows its
          // title to a helper, and the editor and assign sheet note it again (SR3-L1).
          <Text variant="caption" color="textSecondary" testID="tasks-from-notes-private-source">
            {t('tasks.fromNotes.privateSource')}
          </Text>
        ) : null}
        {lines.map((line, i) => (
          <CheckboxRow
            key={`${i}-${line}`}
            label={line}
            checked={kept[i] ?? false}
            onToggle={(checked) => setKept((k) => k.map((v, j) => (j === i ? checked : v)))}
            testID={`tasks-from-notes-line-${i}`}
          />
        ))}
      </View>
    </BottomSheet>
  );

  return { open, sheet };
}
