import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { AllergenNotice } from '@/components/allergen-notice';
import { Button } from '@/components/button';
import { Banner } from '@/components/banner';
import { CheckboxRow } from '@/components/checkbox-row';
import { EmptyState } from '@/components/empty-state';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { SectionHeader } from '@/components/section-header';
import { Text } from '@/components/text';
import { Toast } from '@/components/toast';
import type { TopBarAction } from '@/components/top-bar';
import { nameKey } from '@/features/ingredients/catalog-ids';
import { useIngredients } from '@/features/ingredients/use-ingredients';
import { AssumedAtHome } from '@/features/pantry/assumed-at-home';
import { assumedAtHome } from '@/features/pantry/pantry';
import { weekPantry } from '@/features/pantry/tables';
import { useSyncedRows } from '@/lib/sync';
import { track } from '@/lib/analytics';
import { usePlanRows } from '@/features/planner/data';
import { useUndoable } from '@/features/planner/use-undoable';
import { startOfWeek, todayIn, type WeekStart } from '@/features/planner/week';
import type { TaskPrefill } from '@/features/tasks/editor';
import { useListReady } from '@/features/notifications/list-ready';
import { useRecipeRows } from '@/features/recipes/data';
import { useHouseholdAllergies } from '@/features/recipes/use-household-allergies';
import { useOnline } from '@/hooks/use-online';
import { useTheme } from '@/hooks/use-theme';
import { formatList, formatQuantity, type AppLocale, type Region, type UnitSystem } from '@/i18n';

import type { AddAmount, AddChoice } from './add-item';
import { AddItemSheet } from './add-item-sheet';
import { ExportSheet } from './export/export-sheet';
import { itemSources } from './detail';
import { FinishShoppingSheet } from './finish-shopping-sheet';
import {
  FREQUENT_SUGGESTION_HIDES,
  frequentlyBought,
  type FrequentSuggestionHideRow,
} from './frequent';
import { ItemSheet, type ItemEdit } from './item-sheet';
import { useGroceryRows, useListIngredientFacts } from './data';
import { weekNeeds } from './engine';
import { onListUpdated, requestRegenerate, useOpenListWeek, type ListUpdated } from './list-events';
import type { GroceryItemRow } from './tables';
import { usePartnerActivity, useListMembers } from './use-shopping';
import { buildListView, itemQuantity, type ListRowView } from './view';
import {
  useAddItem,
  useDeleteItem,
  useEditItem,
  useFinishShopping,
  useHideSuggestion,
  useMarkHave,
  useToggleItem,
} from './writes';

export type ListHousehold = {
  id: string;
  locale: AppLocale;
  region: Region;
  unitSystem: UnitSystem;
  weekStart: WeekStart;
  timezone: string | null;
  /** Caregivers shop and edit but don't regenerate (spec section 2.2, row 29). */
  canRegenerate: boolean;
  /** The signed-in member, so their own changes don't show the partner banner. */
  userId?: string | null;
};

/**
 * S-13, the List tab (FR-LIST-3 to FR-LIST-5, FR-LIST-11): this week's list by store section,
 * with large check-off rows, quantities in the household's units, source hints, allergen
 * markers (R-LIST-8) and the collapsed "in the cart" group. Everything reads and writes the
 * local copy, so it works offline. While it's open, a plan change shows what changed.
 */
export function ListScreen({
  household,
  focusItemId = null,
  onItemFocused,
  onMakeTask,
}: {
  household: ListHousehold;
  /** An item to open, such as a task's source (FR3-LINK-5). */
  focusItemId?: string | null;
  /** Called when `focusItemId`'s detail closes, so the route can clear it. */
  onItemFocused?: () => void;
  /** "Make a task" from an item, prefilled with its display line (FR3-LINK-1, FR3-LINK-2). */
  onMakeTask?: (prefill: TaskPrefill) => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const online = useOnline();
  const { locale, unitSystem } = household;
  const weekStart = useMemo(
    () => startOfWeek(todayIn(household.timezone), household.weekStart),
    [household.timezone, household.weekStart],
  );
  useOpenListWeek(weekStart);

  const { lists, items, sources, pantry, purchases, loading } = useGroceryRows();
  const plan = usePlanRows();
  const recipeRows = useRecipeRows();
  const ingredients = useIngredients(locale);
  const { people } = useHouseholdAllergies(household.id);
  const toggleItem = useToggleItem();
  const addItem = useAddItem();
  const { facts } = useListIngredientFacts();
  const [adding, setAdding] = useState(false);
  // When the add sheet opened: the frequently bought window ends then (R-MEM-2).
  const [addOpenedAt, setAddOpenedAt] = useState(0);
  const openAdd = () => {
    setAddOpenedAt(Date.now());
    setAdding(true);
  };
  const [exporting, setExporting] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const editItem = useEditItem();
  const markHave = useMarkHave(household.id);
  const deleteItem = useDeleteItem();
  const undoable = useUndoable(() => setMessage(null));
  const listReady = useListReady(household.id, weekStart, household.timezone);
  const members = useListMembers(household.id);
  const finishShopping = useFinishShopping();
  const hideSuggestion = useHideSuggestion(household.id);
  const hides = useSyncedRows<FrequentSuggestionHideRow>(FREQUENT_SUGGESTION_HIDES.name).rows;
  const [finishing, setFinishing] = useState<'confirm' | 'saving' | null>(null);
  const me = household.userId ?? null;

  const list = lists.find((l) => !l.deleted_at && l.is_default && l.week_start === weekStart);
  const listId = list?.id ?? null;
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const partnerActive = usePartnerActivity(listId, items, me);

  const nameOf = useCallback(
    (item: GroceryItemRow) => {
      if (item.custom_name) return item.custom_name;
      if (!item.ingredient_id) return t('list.unknownItem');
      const count = item.dimension === 'count' ? item.quantity_base : null;
      return ingredients.nameFor(item.ingredient_id, count) ?? t('list.unknownItem');
    },
    [ingredients, t],
  );
  const hidden = undoable.hidden;
  const view = useMemo(() => {
    return buildListView({
      listId: listId ?? '',
      items: hidden.length ? items.filter((i) => !hidden.includes(i.id)) : items,
      sources,
      system: unitSystem,
      locale,
      nameOf,
      allergensOf: (id) => ingredients.allergens(id),
      people,
    });
  }, [listId, items, hidden, sources, unitSystem, locale, ingredients, people, nameOf]);

  // FR-PAN-3: the staples this week's plan uses, which the list leaves off.
  const staples = useMemo(() => {
    if (!listId) return [];
    const needs = weekNeeds({
      entries: plan.entries,
      recipes: recipeRows.recipes,
      lines: recipeRows.lines,
      weekStart,
      ingredients: facts,
      pantry: weekPantry(pantry, weekStart),
    });
    return assumedAtHome({
      staples: needs.staples,
      listId,
      items,
      nameOf: (id) => ingredients.name(id) ?? t('list.unknownItem'),
      locale,
    });
  }, [listId, plan.entries, recipeRows, weekStart, facts, pantry, items, ingredients, locale, t]);

  // FR-MEM-3: frequently bought, for the add item sheet. Worked out when the sheet opens.
  const frequent = useMemo(() => {
    if (!adding || !listId) return [];
    const staplesNow = new Set(
      pantry.filter((r) => !r.deleted_at && r.status === 'staple').map((r) => r.ingredient_id),
    );
    return frequentlyBought({
      events: purchases,
      items,
      listId,
      staples: staplesNow,
      hides,
      now: addOpenedAt,
    }).map((ingredientId) => ({
      ingredientId,
      name: ingredients.name(ingredientId) ?? t('list.unknownItem'),
    }));
  }, [adding, addOpenedAt, listId, pantry, purchases, items, hides, ingredients, t]);

  // FR-LIST-3: a short summary when a recalculation changes the open list.
  useEffect(
    () =>
      onListUpdated((update: ListUpdated) => {
        if (update.listId !== null && update.listId !== listId) return;
        const { added, changed, removed } = update.summary;
        const parts = [
          added ? t('list.added', { count: added }) : null,
          changed ? t('list.changed', { count: changed }) : null,
          removed ? t('list.removed', { count: removed }) : null,
        ].filter((p): p is string => p !== null);
        if (parts.length) setMessage(t('list.updated', { changes: formatList(parts, locale) }));
        else if (update.regenerated) setMessage(t('list.upToDate'));
      }),
    [listId, locale, t],
  );

  const detailOf = (row: ListRowView) =>
    [
      row.quantity ? formatQuantity(row.quantity, locale) : null,
      row.meals
        ? t('list.forMeals', { count: row.meals })
        : row.origin === 'manual'
          ? t('list.manual')
          : null,
      row.planChanged ? t('list.planChanged') : null,
    ]
      .filter((p): p is string => p !== null)
      .join(t('list.detailSeparator'));

  const add = async (
    choice: AddChoice,
    amount: AddAmount | null,
    source: 'typed' | 'suggestion_catalog' | 'suggestion_frequent' | 'assumed_at_home',
  ) => {
    if (!listId) return;
    setAdding(false);
    const result = await addItem({ listId, items, choice, amount, source });
    const name =
      choice.kind === 'text'
        ? choice.name.trim()
        : (ingredients.name(choice.ingredientId) ?? t('list.unknownItem'));
    setMessage(
      result.kind === 'insert'
        ? t('list.add.added', { name })
        : result.kind === 'merge'
          ? t('list.add.merged', { name })
          : t('list.add.exists', { name }),
    );
  };

  // FR-PAN-3, R-PAN-3: one tap puts a staple on this week's list, overriding the staple.
  const addStaple = (ingredientId: string) => {
    void add(
      { kind: 'ingredient', ingredientId, sectionId: facts.section(ingredientId) },
      null,
      'assumed_at_home',
    );
  };

  // FR-LIST-10: purchases for anything checked without one, and the cart moves to history.
  const finish = async () => {
    if (!listId) return;
    setFinishing('saving');
    try {
      const done = await finishShopping({ listId, items, events: purchases });
      setCartOpen(false);
      setMessage(t('list.finish.done', { count: done.checkedCount }));
    } catch {
      setMessage(t('list.finish.failed'));
    } finally {
      setFinishing(null);
    }
  };

  const detailItem = detailId ? byId.get(detailId) : undefined;
  const closeDetail = () => {
    setDetailId(null);
    if (focusItemId) onItemFocused?.();
  };
  // A task's source chip opens its item here (FR3-LINK-5), once it's on the device.
  const [focusedItem, setFocusedItem] = useState<string | null>(null);
  if (focusItemId !== focusedItem) {
    if (!focusItemId) setFocusedItem(null);
    else if (byId.has(focusItemId)) {
      setFocusedItem(focusItemId);
      setDetailId(focusItemId);
    }
  }
  const makeTask = (item: GroceryItemRow) => {
    if (!onMakeTask) return;
    closeDetail();
    const quantity = itemQuantity(item, unitSystem);
    const name = nameOf(item);
    onMakeTask({
      // The item's display line, such as "2 L milk" (FR3-LINK-2).
      title: quantity
        ? t('tasks.prefill.item', { amount: formatQuantity(quantity, locale), name })
        : name,
      date: null,
      source: { kind: 'source.grocery_item', id: item.id },
    });
  };

  const saveEdit = async (item: GroceryItemRow, edit: ItemEdit) => {
    closeDetail();
    if (await editItem(item, edit)) setMessage(t('list.item.saved', { name: nameOf(item) }));
  };
  const have = async (item: GroceryItemRow) => {
    closeDetail();
    if (!list) return;
    await markHave(item, list.week_start, pantry);
    setMessage(t('list.item.haveDone', { name: nameOf(item) }));
  };
  // Deletes are final tombstones, so the delete is held back behind the undo bar.
  const remove = (item: GroceryItemRow) => {
    closeDetail();
    undoable.hold({
      message: t('list.item.deleted', { name: nameOf(item) }),
      hidden: [item.id],
      commit: () => deleteItem(item),
    });
  };

  // FR-LIST-9: "checked by <member>" once the household has more than one member.
  const checkedByOf = (row: ListRowView) => {
    if (!row.checkedBy) return undefined;
    const index = members ? members.findIndex((m) => m.userId === row.checkedBy) : -1;
    const several = members ? members.length > 1 : row.checkedBy !== me;
    if (!several) return undefined;
    return {
      name: (index >= 0 ? members?.[index].displayName : null) ?? t('household.members.unnamed'),
      memberIndex: Math.max(index, 0),
    };
  };

  const renderRow = (row: ListRowView, testID: string) => {
    const item = byId.get(row.id);
    return (
      <View key={row.id}>
        <CheckboxRow
          label={row.name}
          detail={detailOf(row) || undefined}
          checked={row.checked}
          checkedBy={checkedByOf(row)}
          onToggle={(checked) => {
            if (item) void toggleItem(item, checked, purchases);
          }}
          details={{
            accessibilityLabel: t('list.item.details', { name: row.name }),
            onPress: () => setDetailId(row.id),
          }}
          testID={testID}
        />
        {row.allergens.map((match) => (
          <AllergenNotice
            key={match.allergen}
            variant="inline"
            allergen={t(nameKey(match.allergen))}
            person={formatList(match.people, locale)}
            style={{ marginHorizontal: theme.space[4], marginBottom: theme.space[2] }}
            testID={`${testID}-allergen-${match.allergen.slice('allergen.'.length)}`}
          />
        ))}
      </View>
    );
  };

  const empty = !loading && view.total === 0;
  const actions: TopBarAction[] = [];
  if (household.canRegenerate && view.total > 0) {
    actions.push({
      label: t('list.regenerate'),
      onPress: requestRegenerate,
      testID: 'list-regenerate',
    });
  }
  if (listId) {
    actions.push({ label: t('list.addShort'), onPress: () => openAdd(), testID: 'list-add' });
  }
  const topActions =
    actions.length === 2
      ? ([actions[0], actions[1]] as const)
      : actions.length === 1
        ? ([actions[0]] as const)
        : undefined;
  const allDone = !loading && view.total > 0 && view.sections.length === 0;

  return (
    <View style={styles.fill}>
      <Screen
        title={t('list.title')}
        actions={topActions}
        banner={
          !online ? (
            <Banner variant="offline" message={t('list.offline')} testID="list-offline" />
          ) : partnerActive ? (
            <Banner
              variant="partnerActivity"
              message={t('list.partnerActivity')}
              testID="list-partner-activity"
            />
          ) : null
        }
        testID="list-screen"
      >
        {empty ? (
          <EmptyState
            icon="list"
            message={t('list.empty')}
            actionLabel={t('list.planMeals')}
            onAction={() => router.navigate('/plan')}
            testID="list-empty"
          />
        ) : null}
        {empty && listId ? (
          <Button
            variant="secondary"
            icon="add"
            label={t('list.addItem')}
            onPress={() => openAdd()}
            testID="list-empty-add"
          />
        ) : null}
        {view.total > 0 && listReady.state !== 'unknown' ? (
          listReady.state === 'sent' ? (
            <Text color="textSecondary" testID="list-ready-sent">
              {t('list.ready.sentToday')}
            </Text>
          ) : (
            <Button
              variant="secondary"
              label={t('list.ready.button')}
              accessibilityHint={t('list.ready.hint')}
              loading={listReady.state === 'sending'}
              onPress={() =>
                void listReady
                  .announce()
                  .then((ok) => setMessage(ok ? t('list.ready.sent') : t('list.ready.failed')))
              }
              testID="list-ready"
            />
          )
        ) : null}
        {allDone ? (
          <Text color="textSecondary" testID="list-all-done">
            {t('list.allDone')}
          </Text>
        ) : null}
        {view.sections.map((section) => (
          <View
            key={section.sectionId}
            testID={`list-section-${section.sectionId.slice('section.'.length)}`}
          >
            <SectionHeader
              title={t(nameKey(section.sectionId))}
              trailing={t('list.count', { count: section.rows.length })}
              style={{ marginHorizontal: -theme.space[4] }}
            />
            <View
              style={[
                styles.group,
                { borderRadius: theme.radius.card, borderColor: theme.color.border },
              ]}
            >
              {section.rows.map((row, i) =>
                renderRow(row, `list-item-${section.sectionId.slice('section.'.length)}-${i}`),
              )}
            </View>
          </View>
        ))}
        <AssumedAtHome staples={staples} onAdd={addStaple} />
        {view.cart.length ? (
          <View testID="list-cart">
            <ListRow
              title={t('list.inCart')}
              variant="value"
              value={t('list.count', { count: view.cart.length })}
              accessibilityHint={cartOpen ? t('list.hideCart') : t('list.showCart')}
              onPress={() => setCartOpen((open) => !open)}
              testID="list-cart-toggle"
            />
            {cartOpen ? (
              <View
                style={[
                  styles.group,
                  { borderRadius: theme.radius.card, borderColor: theme.color.border },
                ]}
              >
                {view.cart.map((row, i) => renderRow(row, `list-cart-item-${i}`))}
              </View>
            ) : null}
            <Button
              variant={allDone ? 'primary' : 'secondary'}
              label={t('list.finish.action')}
              onPress={() => setFinishing('confirm')}
              testID="list-finish"
            />
          </View>
        ) : null}
        {list ? (
          <Button
            variant="secondary"
            icon="share"
            label={t('list.export.open')}
            onPress={() => setExporting(true)}
            testID="list-export"
          />
        ) : null}
        {list && exporting ? (
          <ExportSheet
            visible
            onClose={() => setExporting(false)}
            view={view}
            weekStart={list.week_start}
            locale={locale}
            householdId={household.id}
          />
        ) : null}
        <FinishShoppingSheet
          visible={finishing !== null}
          checkedCount={view.cart.length}
          uncheckedCount={view.total - view.cart.length}
          busy={finishing === 'saving'}
          onConfirm={() => void finish()}
          onClose={() => setFinishing(null)}
        />
        <AddItemSheet
          visible={adding}
          ingredients={ingredients}
          sectionOf={(id) => facts.section(id)}
          locale={locale}
          region={household.region}
          unitSystem={unitSystem}
          onAdd={(choice, amount, source) => void add(choice, amount, source)}
          frequent={frequent}
          onAddFrequent={(ingredientId, rank) => {
            track('frequent_suggestion_used', { rank });
            void add(
              { kind: 'ingredient', ingredientId, sectionId: facts.section(ingredientId) },
              null,
              'suggestion_frequent',
            );
          }}
          onHideFrequent={(ingredientId) => {
            hideSuggestion(ingredientId, hides).then(
              () => undefined,
              () => setMessage(t('list.add.hideFailed')),
            );
          }}
          onClose={() => setAdding(false)}
        />
        {detailItem && !detailItem.deleted_at ? (
          <ItemSheet
            item={detailItem}
            name={nameOf(detailItem)}
            sources={itemSources(detailItem.id, sources, plan.entries, recipeRows.recipes)}
            locale={locale}
            region={household.region}
            unitSystem={unitSystem}
            onSave={(edit) => void saveEdit(detailItem, edit)}
            onHave={() => void have(detailItem)}
            onDelete={() => remove(detailItem)}
            onMakeTask={onMakeTask ? () => makeTask(detailItem) : undefined}
            onClose={closeDetail}
          />
        ) : null}
      </Screen>
      <Toast
        visible={message !== null}
        message={message ?? ''}
        onDismiss={() => setMessage(null)}
        testID="list-updated"
      />
      <Toast
        visible={undoable.current !== null}
        message={undoable.current?.message ?? ''}
        variant="undo"
        actionLabel={t('list.item.undo')}
        onAction={undoable.undo}
        onDismiss={undoable.settle}
        testID="list-undo"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  group: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
});
