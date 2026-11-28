import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { RadioOption } from '@/components/radio-option';
import { useTheme } from '@/hooks/use-theme';

export type ChoreScope = 'one' | 'all';

/**
 * Asks whether a chore's edit or delete is for this occurrence or the whole chore (FR3-CHORE-5,
 * FR3-TASK-8). Deleting "this occurrence" skips it; editing it reassigns or skips that one only,
 * since an occurrence stores nothing else (R3-CHORE-1).
 */
export function ChoreScopeSheet({
  action,
  onPick,
  onClose,
}: {
  /** Null when closed. */
  action: 'edit' | 'delete' | null;
  onPick: (scope: ChoreScope) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const kind = action ?? 'delete';
  return (
    <BottomSheet
      visible={action !== null}
      onClose={onClose}
      title={t(`tasks.scope.${kind}.title`)}
      testID="task-scope"
    >
      <View style={{ gap: theme.space[3] }}>
        <RadioOption
          label={t(`tasks.scope.${kind}.one`)}
          description={t(`tasks.scope.${kind}.oneHint`)}
          selected={false}
          onPress={() => onPick('one')}
          testID="task-scope-one"
        />
        <RadioOption
          label={t(`tasks.scope.${kind}.all`)}
          description={t(`tasks.scope.${kind}.allHint`)}
          selected={false}
          onPress={() => onPick('all')}
          testID="task-scope-all"
        />
      </View>
    </BottomSheet>
  );
}
