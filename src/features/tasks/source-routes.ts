import type { Href } from 'expo-router';

import type { SyncRow } from '@/lib/sync/types';

import type { TaskSourceKind } from './tables';

/** Where a task's source chip goes (FR3-LINK-5): the screen that opens the source, by its ID. */
export function sourceHref(kind: TaskSourceKind, row: SyncRow): Href | null {
  switch (kind) {
    case 'source.plan_entry':
      // The Plan tab on the entry's week, with the entry open (S-12).
      return typeof row.date === 'string'
        ? { pathname: '/plan', params: { date: row.date, entry: row.id } }
        : null;
    case 'source.grocery_item':
      // The List tab with the item's detail open (S-15).
      return { pathname: '/list', params: { item: row.id } };
    case 'source.event':
      // Event detail (S-38).
      return { pathname: '/calendar/[id]', params: { id: row.id } };
    case 'source.document':
      // The document viewer (S-42), which opens behind the vault lock (FR3-LINK-4).
      return { pathname: '/household/documents/[id]', params: { id: row.id } };
    default:
      return null;
  }
}
