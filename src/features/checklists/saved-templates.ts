import { daysBetween, addDays, type PlanDate } from '@/features/planner/week';
import type { TaskRow } from '@/features/tasks/tables';
import { dueDate } from '@/features/tasks/view';
import { getSupabase } from '@/lib/supabase';

/**
 * Saved task templates (K-03, FR3-CHK-7, Premium): a household's checklist or selection of tasks
 * saved with its titles and relative due offsets, and applied later as a new checklist with the
 * offsets counted from today. Read and written online; the server refuses them on Free
 * (FR3-PAY-2). The pure parts are tested on their own.
 */

export type SavedTemplateItem = {
  position: number;
  /** The member's text, or null for an unedited starter item (R3-TASK-2). */
  title: string | null;
  template_item_id: string | null;
  /** Days from the day it's applied, or null for Anytime. */
  due_offset_days: number | null;
};

export type SavedTemplate = { id: string; name: string; items: SavedTemplateItem[] };

/** Template names are a household's own words, up to 60 characters (database check). */
export const TEMPLATE_NAME_LENGTH = 60;
/** The most items one template keeps (database check). */
export const TEMPLATE_ITEMS_MAX = 200;

/**
 * A template's items from tasks: dated tasks first, by date, then Anytime, each keeping its
 * title or starter item ID. Offsets count from the earliest date, so the template starts on the
 * day it's applied.
 */
export function templateItemsFromTasks(
  tasks: readonly TaskRow[],
  timeZone: string,
): SavedTemplateItem[] {
  const dated = tasks
    .map((task) => ({ task, date: dueDate(task, timeZone) }))
    .sort((a, b) => {
      if (a.date === b.date)
        return (a.task.created_at ?? '').localeCompare(b.task.created_at ?? '');
      if (a.date === null) return 1;
      if (b.date === null) return -1;
      return a.date < b.date ? -1 : 1;
    })
    .slice(0, TEMPLATE_ITEMS_MAX);
  const first = dated.find((entry) => entry.date !== null)?.date ?? null;
  return dated.map(({ task, date }, position) => ({
    position,
    title: task.title,
    template_item_id: task.title ? null : task.template_item_id,
    due_offset_days: date && first ? daysBetween(first, date) : null,
  }));
}

/** What applying writes: a checklist naming the template, anchored today, and its tasks. */
export function applySavedTemplate(
  template: SavedTemplate,
  options: { checklistId: string; today: PlanDate },
) {
  const items = [...template.items].sort((a, b) => a.position - b.position);
  return {
    checklist: { template_id: null, saved_template_id: template.id, anchor_date: options.today },
    tasks: items.map((item) => ({
      title: item.title,
      template_item_id: item.title ? null : item.template_item_id,
      due_date: item.due_offset_days === null ? null : addDays(options.today, item.due_offset_days),
      assignee_user_id: null,
      shared: false,
      source_kind: 'source.checklist' as const,
      source_id: options.checklistId,
    })),
  };
}

/** Whether the server refused a write for want of Premium (RLS, FR3-PAY-2). */
export function isPremiumRefusal(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '42501';
}

type TemplateRow = { id: string; name: string; task_template_items: SavedTemplateItem[] };

/** The household's saved templates, newest first. Empty on Free: RLS hides them. */
export async function fetchSavedTemplates(householdId: string): Promise<SavedTemplate[]> {
  const { data, error } = await getSupabase()
    .from('task_templates')
    .select('id, name, task_template_items(position, title, template_item_id, due_offset_days)')
    .eq('household_id', householdId)
    .order('created_at', { ascending: false })
    .returns<TemplateRow[]>();
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    items: [...row.task_template_items].sort((a, b) => a.position - b.position),
  }));
}

/** Saves a template and its items. If the items fail, the template is removed again. */
export async function saveTemplate(
  householdId: string,
  name: string,
  items: readonly SavedTemplateItem[],
): Promise<string> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('task_templates')
    .insert({ household_id: householdId, name: name.trim() })
    .select('id')
    .single<{ id: string }>();
  if (error) throw error;
  const { error: itemsError } = await supabase
    .from('task_template_items')
    .insert(items.map((item) => ({ ...item, household_id: householdId, template_id: data.id })));
  if (itemsError) {
    await supabase.from('task_templates').delete().eq('id', data.id);
    throw itemsError;
  }
  return data.id;
}

export async function deleteTemplate(id: string): Promise<void> {
  const { error } = await getSupabase().from('task_templates').delete().eq('id', id);
  if (error) throw error;
}
