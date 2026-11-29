import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  AppState,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type ScrollView,
} from 'react-native';

import { AllergenNotice } from '@/components/allergen-notice';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { PRESSED_OPACITY } from '@/components/focus-ring';
import { IconButton } from '@/components/icon-button';
import { ProgressBar } from '@/components/progress-bar';
import { Screen } from '@/components/screen';
import { Tag } from '@/components/tag';
import { EmptyState } from '@/components/empty-state';
import { Text } from '@/components/text';
import { Toast } from '@/components/toast';
import type { TopBarProps } from '@/components/top-bar';
import { BusyDayMarker, BusyMarkButton } from '@/features/calendar/busy-marker';
import { useIngredients } from '@/features/ingredients/use-ingredients';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, formatList, formatNumber, type AppLocale } from '@/i18n';
import { useEntitlement } from '@/features/subscription/entitlement';
import { usePremiumSheet } from '@/features/subscription/premium-sheet';
import type { TaskPrefill } from '@/features/tasks/editor';

import { usePlanWeek } from './data';
import { AddSheet, type AddTarget } from './add-sheet';
import { CopyWeekSheet } from './copy-week-sheet';
import { ApplyTemplateSheet, SaveTemplateSheet } from './template-sheets';
import {
  saveTemplate,
  templateCopies,
  templateFromWeek,
  useApplyTemplate,
  type WeekTemplate,
} from './templates';
import { EntryActionsSheet, type EntryTarget } from './entry-actions-sheet';
import { EntrySheet, type EntryChange } from './entry-sheet';
import { leftoverCandidates, leftoverSource, linksBrokenByMove } from './leftovers';
import {
  defaultServings,
  entryAllergens,
  hasBabyPlate,
  nextPosition,
  planWeekCopy,
  portionsFor,
  slotEntries,
  weekEntries,
} from './plan';
import { SLOTS, type PlanEntryRow, type Slot } from './tables';
import { usePlanPeople } from './use-plan-people';
import { useEasyDinner } from './use-easy-dinner';
import { useUndoable } from './use-undoable';
import { dinnersPlanned, useWeekPlannedEvent } from './week-planned';
import {
  useAddEntry,
  useCopyWeek,
  useEntryActions,
  useSetPortions,
  useSetServings,
} from './writes';
import {
  addDays,
  FREE_HISTORY_DAYS,
  startOfWeek,
  todayIn,
  toDate,
  weekDates,
  type PlanDate,
  type WeekStart,
} from './week';

export type PlanHousehold = {
  id: string;
  locale: AppLocale;
  weekStart: WeekStart;
  timezone: string | null;
};

export type PlanWeekActions = {
  /** Opens the add sheet for a slot (S-11). */
  onAdd?: (date: PlanDate, slot: Slot) => void;
  /** Opens an entry (S-12). */
  onOpenEntry?: (entry: PlanEntryRow) => void;
  /** Long-press actions on an entry (FR-PLAN-7). */
  onEntryActions?: (entry: PlanEntryRow) => void;
  /** "Copy last week" (FR-PLAN-9); offered when last week has entries. */
  onCopyLastWeek?: (start: PlanDate) => void;
  /** "Apply a template" (FR-PLAN-10, Premium). */
  onApplyTemplate?: (start: PlanDate) => void;
  /**
   * This device's own change has just planned the week (FR-PLAN-12), once per week: the push
   * prompt (FR-NOT-2) follows it.
   */
  onWeekPlanned?: (start: PlanDate) => void;
};

/** Today in the household's timezone, checked again when the app comes back. */
function useToday(timezone: string | null): PlanDate {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setNow(Date.now());
    });
    return () => subscription.remove();
  }, []);
  return useMemo(() => todayIn(timezone, new Date(now)), [timezone, now]);
}

/** Swiping sideways changes the week (FR-PLAN-2); vertical drags still scroll. */
function useWeekSwipe(onSwipe: (direction: -1 | 1) => void) {
  return useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
        onPanResponderRelease: (_, g) => {
          if (Math.abs(g.dx) > 64) onSwipe(g.dx < 0 ? 1 : -1);
        },
      }),
    [onSwipe],
  );
}

/** Servings for a new entry until the household's people are known. */
const DEFAULT_SERVINGS = 2;

const dayFormat = { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
const rangeFormat = { month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
const shortDayFormat = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
} as const;

/**
 * S-10, the Plan tab (FR-PLAN-1, FR-PLAN-2, FR-PLAN-11, FR-ONB-5): one week from the
 * household's week start, 7 days of 5 slots, with previous, next, today and swiping. Empty
 * slots stay compact. Entries show allergen markers for people who eat them. Everything
 * reads the local copy, so it works offline.
 */
export function PlanWeekScreen({
  household,
  canWrite: canWriteProp,
  actions: overrides = {},
  headerActions,
  focusDate = null,
  focusEntryId = null,
  onEntryFocused,
  onMakeTask,
}: {
  household: PlanHousehold;
  canWrite: boolean;
  /** A day to open on, such as one tapped in the Calendar tab (FR2-CAL-5). */
  focusDate?: PlanDate | null;
  /** An entry to open, such as a task's source (FR3-LINK-5). */
  focusEntryId?: string | null;
  /** Called when `focusEntryId`'s sheet closes, so the route can clear it. */
  onEntryFocused?: () => void;
  /** "Make a task" from an entry, prefilled with the meal and its date (FR3-LINK-1, FR3-LINK-2). */
  onMakeTask?: (prefill: TaskPrefill) => void;
  /** Replaces the screen's own handlers, for tests and later items. */
  actions?: PlanWeekActions;
  /** Trailing header actions, such as the inbox bell (S-24). */
  headerActions?: TopBarProps['actions'];
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { locale } = household;
  const today = useToday(household.timezone);
  const currentStart = startOfWeek(today, household.weekStart);
  const [shown, setShown] = useState<PlanDate | null>(focusDate);
  // A new day to open on shows its week, even when the tab was already open.
  const [openedOn, setOpenedOn] = useState(focusDate);
  if (focusDate !== openedOn) {
    setOpenedOn(focusDate);
    if (focusDate) setShown(focusDate);
  }
  // A changed week start regroups the display only (spec 3.6); entries keep their dates.
  const start = startOfWeek(shown ?? currentStart, household.weekStart);
  const days = useMemo(() => weekDates(start), [start]);
  const week = usePlanWeek(start);
  const people = usePlanPeople(household.id);
  const ingredients = useIngredients(locale);
  const addEntry = useAddEntry(locale);
  const [adding, setAdding] = useState<AddTarget | null>(null);
  const [acting, setActing] = useState<PlanEntryRow | null>(null);
  const [opened, setOpened] = useState<PlanEntryRow | null>(null);
  const [choosingCopy, setChoosingCopy] = useState(false);
  const copyWeek = useCopyWeek();
  const [templateSheet, setTemplateSheet] = useState<'save' | 'apply' | null>(null);
  const applyTemplateEntries = useApplyTemplate();
  const { isPremium } = useEntitlement();
  // Weeks before the free history window are Premium (FR-PLAN-2, FR-PAY-6, D-9): the server
  // returns nothing for them, so the week shows the history prompt and can't be edited.
  const lockedWeek = !isPremium && start < addDays(currentStart, -FREE_HISTORY_DAYS);
  const canWrite = canWriteProp && !lockedWeek;
  const { openPremiumSheet } = usePremiumSheet();
  const setPortions = useSetPortions();
  const setServings = useSetServings();
  const entryActions = useEntryActions();
  const failed = useCallback(() => Alert.alert(t('plan.actions.failed')), [t]);
  const undoable = useUndoable(failed);
  const actions: PlanWeekActions = {
    onAdd: canWrite ? (date, slot) => setAdding({ date, slot }) : undefined,
    onOpenEntry: setOpened,
    onEntryActions: canWrite ? setActing : undefined,
    onCopyLastWeek: canWrite ? () => startCopy() : undefined,
    onApplyTemplate: canWrite ? () => openTemplates('apply') : undefined,
    ...overrides,
  };
  // Entries waiting on an undo bar are hidden until it goes (FR-PLAN-7).
  const shownEntries = useMemo(() => {
    if (lockedWeek) return [];
    const hidden = new Set(undoable.hidden);
    return week.entries.filter((e) => !hidden.has(e.id));
  }, [week.entries, undoable.hidden, lockedWeek]);
  // "6 of 7 dinners planned" and the week-planned event (FR-PLAN-12).
  const dinners = dinnersPlanned(shownEntries, start);
  const noteChange = useWeekPlannedEvent(household.id, start, today, dinners, () =>
    actions.onWeekPlanned?.(start),
  );
  const titleOf = (entry: PlanEntryRow) =>
    (entry.recipe_id ? week.titles.get(entry.recipe_id) : undefined) ??
    entry.free_text ??
    t('plan.deletedRecipe');
  // Every entry the device has, less those waiting on an undo bar, so leftover links can
  // reach the week before (FR-PLAN-8).
  const allEntries = useMemo(() => {
    const hidden = new Set(undoable.hidden);
    return week.all.filter((e) => !hidden.has(e.id));
  }, [week.all, undoable.hidden]);
  // A task's source chip opens its entry here (FR3-LINK-5), once it's on the device.
  const [focusedEntry, setFocusedEntry] = useState<string | null>(null);
  if (focusEntryId !== focusedEntry) {
    const entry = week.all.find((e) => e.id === focusEntryId && !e.deleted_at);
    if (!focusEntryId) setFocusedEntry(null);
    else if (entry) {
      setFocusedEntry(focusEntryId);
      setOpened(entry);
    }
  }
  const sourceOf = (entry: PlanEntryRow) => leftoverSource(entry, allEntries, household.weekStart);
  const describeEntry = (entry: PlanEntryRow) => ({
    title: titleOf(entry),
    when: t('plan.leftovers.when', {
      day: formatDate(toDate(entry.date), locale, shortDayFormat),
      slot: t(`plan.slots.${entry.slot}`),
    }),
  });

  const runAction = async (task: () => Promise<unknown>) => {
    setActing(null);
    noteChange();
    try {
      await task();
    } catch {
      failed();
    }
  };
  const moveEntry = (entry: PlanEntryRow, target: EntryTarget) =>
    runAction(() =>
      entryActions.move(
        entry,
        { ...target, position: nextPosition(week.all, target.date, target.slot) },
        linksBrokenByMove(entry, target, allEntries, household.weekStart),
      ),
    );
  const duplicateEntry = (entry: PlanEntryRow, target: EntryTarget) =>
    runAction(() =>
      entryActions.duplicate(entry, week.portions, {
        ...target,
        position: nextPosition(week.all, target.date, target.slot),
      }),
    );
  const saveEntry = (entry: PlanEntryRow, change: EntryChange) => {
    setOpened(null);
    void runAction(() =>
      change.kind === 'portions'
        ? setPortions(entry, change.portions, week.portions)
        : setServings(entry, change.servings),
    );
  };
  const lastWeekCount = weekEntries(week.all, addDays(start, -7)).length;
  const copyLastWeek = async (mode: 'add' | 'replace') => {
    setChoosingCopy(false);
    noteChange();
    const kept = mode === 'add' ? shownEntries : [];
    const copies = planWeekCopy(week.all, addDays(start, -7), start, kept);
    const replaced = mode === 'replace' ? shownEntries.map((e) => e.id) : [];
    try {
      const ids = await copyWeek(copies, week.portions, mode);
      if (mode === 'replace') {
        // This week's old entries go when the undo bar does; undo removes the copies.
        undoable.hold({
          message: t('plan.copy.replaced'),
          hidden: replaced,
          commit: () => entryActions.remove(replaced, { track: false }),
          undo: () => entryActions.remove(ids, { track: false }),
        });
      }
    } catch {
      failed();
    }
  };
  function startCopy() {
    if (shownEntries.length === 0) void copyLastWeek('add');
    else setChoosingCopy(true);
  }
  // Saved templates are Premium (FR-PLAN-10); a free household gets the Premium sheet.
  function openTemplates(sheet: 'save' | 'apply') {
    if (isPremium) setTemplateSheet(sheet);
    else openPremiumSheet('template');
  }
  const applyTemplate = async (template: WeekTemplate, mode: 'add' | 'replace') => {
    noteChange();
    const kept = mode === 'add' ? shownEntries : [];
    const copies = templateCopies(
      template,
      start,
      kept,
      new Set(week.titles.keys()),
      people.people,
    );
    const replaced = mode === 'replace' ? shownEntries.map((e) => e.id) : [];
    try {
      const ids = await applyTemplateEntries(copies, mode);
      if (mode === 'replace') {
        undoable.hold({
          message: t('plan.templates.replaced', { name: template.name }),
          hidden: replaced,
          commit: () => entryActions.remove(replaced, { track: false }),
          undo: () => entryActions.remove(ids, { track: false }),
        });
      }
    } catch {
      failed();
    }
  };
  // Easy dinners on busy days (B-01.3); free households get the Premium prompt.
  const easyDinner = useEasyDinner({
    householdId: household.id,
    locale,
    weekStart: household.weekStart,
    today,
    days,
    canWrite,
    entries: shownEntries,
    allEntries,
    portions: week.portions,
    people: people.people,
    ingredientIdsOf: week.ingredientIdsOf,
    servings: defaultServings(people.people) ?? DEFAULT_SERVINGS,
    hold: undoable.hold,
    noteChange,
    onError: failed,
  });
  const removeEntry = (entry: PlanEntryRow) => {
    setActing(null);
    noteChange();
    undoable.hold({
      message: t('plan.actions.removed', { title: titleOf(entry) }),
      hidden: [entry.id],
      commit: () => entryActions.remove([entry.id]),
    });
  };

  const goTo = useCallback(
    (next: PlanDate) => setShown(next === currentStart ? null : next),
    [currentStart, setShown],
  );
  const swipe = useWeekSwipe(
    useCallback((direction: -1 | 1) => goTo(addDays(start, direction * 7)), [goTo, start]),
  );

  // Today, or the day the screen was opened on, is scrolled into view (FR-PLAN-1, FR2-CAL-5).
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const layout = useRef<{ days: number | null; today: number | null }>({ days: null, today: null });
  const scrolled = useRef<string | null>(null);
  const scrollTarget = focusDate && days.includes(focusDate) ? focusDate : today;
  const scrollToToday = () => {
    const { days: daysY, today: todayY } = layout.current;
    const key = `${start}:${scrollTarget}`;
    // A week without the target day keeps its scroll position, so the week arrows stay in
    // reach; today's position from another week would land mid-list.
    if (!days.includes(scrollTarget)) return;
    if (daysY === null || todayY === null || scrolled.current === key) return;
    scrolled.current = key;
    scrollRef.current?.scrollTo({ y: Math.max(0, daysY + todayY - theme.space[4]) });
  };

  const isCurrent = start === currentStart;
  const range = t('plan.range', {
    start: formatDate(toDate(start), locale, rangeFormat),
    end: formatDate(toDate(addDays(start, 6)), locale, rangeFormat),
  });
  const firstAddDate = isCurrent ? today : start;

  return (
    <View style={styles.grow}>
      <Screen
        title={t('plan.title')}
        actions={headerActions}
        scrollRef={scrollRef}
        testID="plan-screen"
      >
        <View style={[styles.row, { gap: theme.space[2] }]}>
          <IconButton
            icon="back"
            accessibilityLabel={t('plan.previousWeek')}
            onPress={() => goTo(addDays(start, -7))}
            testID="plan-previous"
          />
          <Text
            variant="sectionLabel"
            style={styles.grow}
            accessibilityRole="header"
            testID="plan-range"
          >
            {range}
          </Text>
          <IconButton
            icon="forward"
            accessibilityLabel={t('plan.nextWeek')}
            onPress={() => goTo(addDays(start, 7))}
            testID="plan-next"
          />
        </View>
        {!isCurrent ? (
          <Button
            variant="ghost"
            label={t('plan.today')}
            onPress={() => goTo(currentStart)}
            testID="plan-today"
          />
        ) : null}
        <Button
          variant="ghost"
          label={t('plan.history.open')}
          onPress={() => router.push('/plan/history')}
          testID="plan-history"
        />
        {lockedWeek ? (
          <Card testID="plan-history-locked">
            <View style={{ gap: theme.space[3] }}>
              <Text>{t('plan.history.locked')}</Text>
              <Button
                variant="secondary"
                label={t('premium.seePremium')}
                onPress={() => openPremiumSheet('history')}
                testID="plan-history-see-premium"
              />
            </View>
          </Card>
        ) : null}

        {shownEntries.length > 0 ? (
          <ProgressBar
            variant="segmented"
            value={dinners}
            total={7}
            label={t('plan.progress', {
              planned: formatNumber(dinners, locale),
              total: formatNumber(7, locale),
            })}
            testID="plan-progress"
          />
        ) : null}
        {canWrite && shownEntries.length > 0 && lastWeekCount > 0 && actions.onCopyLastWeek ? (
          <Button
            variant="ghost"
            label={t('plan.copyLastWeek')}
            onPress={() => actions.onCopyLastWeek?.(start)}
            testID="plan-copy-last-week"
          />
        ) : null}
        {canWrite && shownEntries.length > 0 ? (
          <View style={[styles.row, { gap: theme.space[2], flexWrap: 'wrap' }]}>
            <Button
              variant="ghost"
              label={t('plan.saveTemplate')}
              onPress={() => openTemplates('save')}
              testID="plan-save-template"
            />
            {actions.onApplyTemplate ? (
              <Button
                variant="ghost"
                label={t('plan.applyTemplate')}
                onPress={() => actions.onApplyTemplate?.(start)}
                testID="plan-apply-template"
              />
            ) : null}
          </View>
        ) : null}
        {!week.loading && shownEntries.length === 0 && !lockedWeek ? (
          <Card testID="plan-empty">
            <EmptyState
              icon="plan"
              message={t(canWrite ? 'plan.empty' : 'plan.emptyReadOnly')}
              actionLabel={canWrite && actions.onAdd ? t('plan.addMeal') : undefined}
              onAction={() => actions.onAdd?.(firstAddDate, 'dinner')}
              testID="plan-empty-state"
            />
            {canWrite && lastWeekCount > 0 && actions.onCopyLastWeek ? (
              <Button
                variant="secondary"
                label={t('plan.copyLastWeek')}
                onPress={() => actions.onCopyLastWeek?.(start)}
                testID="plan-copy-last-week"
              />
            ) : null}
            {canWrite && actions.onApplyTemplate ? (
              <Button
                variant="ghost"
                label={t('plan.applyTemplate')}
                onPress={() => actions.onApplyTemplate?.(start)}
                testID="plan-apply-template"
              />
            ) : null}
          </Card>
        ) : null}

        <View
          {...swipe.panHandlers}
          onLayout={(e) => {
            layout.current.days = e.nativeEvent.layout.y;
            scrollToToday();
          }}
          style={{ gap: theme.space[3] }}
          testID="plan-days"
        >
          {days.map((date, index) => {
            const isToday = date === today;
            return (
              <View
                key={date}
                onLayout={
                  date === scrollTarget
                    ? (e) => {
                        layout.current.today = e.nativeEvent.layout.y;
                        scrollToToday();
                      }
                    : undefined
                }
              >
                <Card
                  variant={isToday ? 'highlight' : 'default'}
                  testID={`plan-day-${date}`}
                  style={{ gap: theme.space[3] }}
                >
                  <View style={[styles.row, { gap: theme.space[2] }]}>
                    <Text variant="cardTitle" accessibilityRole="header" style={styles.grow}>
                      {formatDate(toDate(date), locale, dayFormat)}
                    </Text>
                    {isToday ? <Tag label={t('plan.today')} testID="plan-today-tag" /> : null}
                    <BusyMarkButton date={date} locale={locale} />
                  </View>
                  <BusyDayMarker date={date} locale={locale} />
                  {easyDinner.actionFor(date)}
                  <DaySlots
                    date={date}
                    index={index}
                    entries={shownEntries}
                    canWrite={canWrite}
                    actions={actions}
                    titleOf={titleOf}
                    isLeftovers={(entry) => sourceOf(entry) !== null}
                    babyPlateOf={(entry) =>
                      hasBabyPlate(portionsFor(entry.id, people.people, week.portions).values())
                    }
                    allergensOf={(entry) =>
                      entryAllergens(
                        entry,
                        week.ingredientIdsOf,
                        (id) => ingredients.allergens(id),
                        people.people,
                        week.portions,
                      )
                    }
                    locale={locale}
                  />
                </Card>
              </View>
            );
          })}
        </View>
        {people.status === 'unavailable' ? (
          <Text variant="caption" color="textSecondary" testID="plan-allergies-unavailable">
            {t('plan.allergiesUnavailable')}
          </Text>
        ) : null}
        <SaveTemplateSheet
          visible={templateSheet === 'save'}
          onSave={(name) =>
            saveTemplate(
              household.id,
              name,
              templateFromWeek(week.all, week.portions, start, week.titles),
            )
          }
          onClose={() => setTemplateSheet(null)}
          onPremiumRequired={() => openPremiumSheet('template', { afterSheet: true })}
        />
        <ApplyTemplateSheet
          visible={templateSheet === 'apply'}
          householdId={household.id}
          weekHasEntries={shownEntries.length > 0}
          onApply={(template, mode) => void applyTemplate(template, mode)}
          onClose={() => setTemplateSheet(null)}
          onPremiumRequired={() => openPremiumSheet('template', { afterSheet: true })}
        />
        <AddSheet
          target={adding}
          locale={locale}
          entries={week.all}
          defaultServings={defaultServings(people.people) ?? DEFAULT_SERVINGS}
          onAdd={async (choice, servings, via) => {
            if (!adding) return;
            noteChange();
            await addEntry({
              ...adding,
              position: nextPosition(week.all, adding.date, adding.slot),
              servings,
              choice,
              via,
            });
            setAdding(null);
          }}
          onClose={() => setAdding(null)}
        />
        <EntrySheet
          entry={opened}
          title={opened ? titleOf(opened) : ''}
          people={people.people}
          peopleStatus={people.status}
          portionRows={week.portions}
          locale={locale}
          canWrite={canWrite}
          leftoversOf={(() => {
            const source = opened ? sourceOf(opened) : null;
            return source ? describeEntry(source) : null;
          })()}
          onSave={saveEntry}
          onMakeTask={
            onMakeTask
              ? (entry) => {
                  setOpened(null);
                  onMakeTask({
                    title: titleOf(entry),
                    date: entry.date,
                    source: { kind: 'source.plan_entry', id: entry.id },
                  });
                }
              : undefined
          }
          onClose={() => {
            setOpened(null);
            if (focusEntryId) onEntryFocused?.();
          }}
        />
        {easyDinner.sheet}
        <CopyWeekSheet
          visible={choosingCopy}
          count={lastWeekCount}
          onChoose={(mode) => void copyLastWeek(mode)}
          onClose={() => setChoosingCopy(false)}
        />
        <EntryActionsSheet
          entry={acting}
          title={acting ? titleOf(acting) : ''}
          days={days}
          locale={locale}
          onMove={(entry, target) => void moveEntry(entry, target)}
          onDuplicate={(entry, target) => void duplicateEntry(entry, target)}
          onRemove={removeEntry}
          leftovers={
            acting
              ? {
                  source: sourceOf(acting),
                  candidates: leftoverCandidates(acting, allEntries, household.weekStart),
                  describe: describeEntry,
                  onLink: (entry, source) =>
                    void runAction(() => entryActions.linkLeftovers(entry, source)),
                  onUnlink: (entry) => void runAction(() => entryActions.unlinkLeftovers(entry)),
                }
              : undefined
          }
          onClose={() => setActing(null)}
        />
      </Screen>
      <Toast
        visible={undoable.current !== null}
        message={undoable.current?.message ?? ''}
        variant="undo"
        actionLabel={t('plan.actions.undo')}
        onAction={undoable.undo}
        onDismiss={undoable.settle}
        testID="plan-undo"
      />
    </View>
  );
}

function DaySlots({
  date,
  index,
  entries,
  canWrite,
  actions,
  titleOf,
  isLeftovers,
  babyPlateOf,
  allergensOf,
  locale,
}: {
  date: PlanDate;
  /** The day's place in the week, 0 to 6, for stable test IDs. */
  index: number;
  entries: readonly PlanEntryRow[];
  canWrite: boolean;
  actions: PlanWeekActions;
  titleOf: (entry: PlanEntryRow) => string;
  isLeftovers: (entry: PlanEntryRow) => boolean;
  babyPlateOf: (entry: PlanEntryRow) => boolean;
  allergensOf: (entry: PlanEntryRow) => ReturnType<typeof entryAllergens>;
  locale: AppLocale;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const filled = SLOTS.map((slot) => ({ slot, list: slotEntries(entries, date, slot) }));
  const empty = filled.filter((s) => s.list.length === 0).map((s) => s.slot);
  const addable = canWrite && actions.onAdd;

  return (
    <View style={{ gap: theme.space[3] }}>
      {filled
        .filter((s) => s.list.length > 0)
        .map(({ slot, list }) => (
          <View key={slot} style={{ gap: theme.space[1] }} testID={`plan-slot-${index}-${slot}`}>
            <View style={[styles.row, { gap: theme.space[2] }]}>
              <Text variant="overline" color="textSecondary" style={styles.grow}>
                {t(`plan.slots.${slot}`)}
              </Text>
              {addable ? (
                <IconButton
                  icon="add"
                  accessibilityLabel={t('plan.addTo', {
                    slot: t(`plan.slots.${slot}`),
                    day: formatDate(toDate(date), locale, dayFormat),
                  })}
                  onPress={() => actions.onAdd?.(date, slot)}
                  testID={`plan-add-${index}-${slot}`}
                />
              ) : null}
            </View>
            {list.map((entry, n) => (
              // A stable test ID by position (day, slot, order), for E2E flows that can't know
              // entry IDs. Not collapsable, so Android keeps it in the view hierarchy.
              <View
                key={entry.id}
                collapsable={false}
                testID={`plan-slot-${index}-${slot}-entry-${n}`}
              >
                <EntryRow
                  entry={entry}
                  title={titleOf(entry)}
                  leftovers={isLeftovers(entry)}
                  babyPlate={babyPlateOf(entry)}
                  matches={allergensOf(entry)}
                  locale={locale}
                  onPress={actions.onOpenEntry}
                  onLongPress={canWrite ? actions.onEntryActions : undefined}
                />
              </View>
            ))}
          </View>
        ))}
      {addable && empty.length ? (
        <View style={[styles.wrap, { gap: theme.space[2] }]}>
          {empty.map((slot) => (
            <Chip
              key={slot}
              variant="action"
              label={t(`plan.slots.${slot}`)}
              onPress={() => actions.onAdd?.(date, slot)}
              testID={`plan-add-${index}-${slot}`}
            />
          ))}
        </View>
      ) : null}
      {!addable && empty.length === SLOTS.length ? (
        <Text color="textSecondary">{t('plan.nothingPlanned')}</Text>
      ) : null}
    </View>
  );
}

function EntryRow({
  entry,
  title,
  leftovers,
  babyPlate,
  matches,
  locale,
  onPress,
  onLongPress,
}: {
  entry: PlanEntryRow;
  title: string;
  /** It's leftovers of an earlier entry, so it adds nothing to the list (FR-PLAN-8). */
  leftovers: boolean;
  /** Someone eats it from a baby plate, which the entry says (FR-PLAN-6). */
  babyPlate: boolean;
  matches: ReturnType<typeof entryAllergens>;
  locale: AppLocale;
  onPress?: (entry: PlanEntryRow) => void;
  onLongPress?: (entry: PlanEntryRow) => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const servings = t('plan.servings', {
    count: entry.servings,
    value: formatNumber(entry.servings, locale),
  });
  const allergens = matches.map((match) => ({
    key: match.allergen.slice('allergen.'.length),
    allergen: t(`allergens.${match.allergen.slice('allergen.'.length)}`),
    person: formatList(match.people, locale),
  }));
  // The row's label replaces its children for screen readers, so it must carry the tags and
  // the allergen warnings too (NFR-A11Y-3, FR-PLAN-11).
  const label = [
    t('plan.entryLabel', { title, servings }),
    leftovers ? t('plan.leftovers.tag') : null,
    babyPlate ? t('plan.entry.babyPlate') : null,
    ...allergens.map(({ allergen, person }) =>
      t('components.allergenNotice.message', { allergen, person }),
    ),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Pressable
      testID={`plan-entry-${entry.id}`}
      onPress={onPress ? () => onPress(entry) : undefined}
      onLongPress={onLongPress ? () => onLongPress(entry) : undefined}
      disabled={!onPress && !onLongPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      accessibilityHint={onLongPress ? t('plan.entryActionsHint') : undefined}
      // Long-press is hard to find with a screen reader, so its menu is also an action.
      accessibilityActions={
        onLongPress ? [{ name: 'longpress', label: t('plan.entryActions') }] : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') onLongPress?.(entry);
      }}
      style={({ pressed }) => [
        {
          minHeight: theme.layout.minTarget,
          justifyContent: 'center',
          gap: theme.space[1],
          opacity: pressed ? PRESSED_OPACITY : 1,
        },
      ]}
    >
      <View style={[styles.row, { gap: theme.space[2] }]}>
        <Text variant="bodyStrong" style={styles.grow}>
          {title}
        </Text>
        <Text variant="caption" color="textSecondary">
          {servings}
        </Text>
      </View>
      {leftovers ? (
        <Tag label={t('plan.leftovers.tag')} testID={`plan-entry-${entry.id}-leftovers`} />
      ) : null}
      {babyPlate ? (
        <Tag label={t('plan.entry.babyPlate')} testID={`plan-entry-${entry.id}-baby-plate`} />
      ) : null}
      {allergens.map(({ key, allergen, person }) => (
        <AllergenNotice
          key={key}
          variant="inline"
          allergen={allergen}
          person={person}
          testID={`plan-entry-${entry.id}-allergen-${key}`}
        />
      ))}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  grow: {
    flex: 1,
  },
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
