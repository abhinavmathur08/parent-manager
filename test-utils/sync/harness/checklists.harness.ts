/**
 * @jest-environment node
 */
// Checklists on two parents' devices, against the real tables from the migrations (K-02.1,
// K-02.2, FR3-CHK-2, FR3-CHK-3, NFR3-OFF-1):
// - a started checklist and its tasks reach the partner within 2 seconds;
// - a dismissed suggestion stays hidden on both devices, and two parents dismissing offline
//   write one row;
// - a parent changed to family member loses every checklist row from their device (SR3-L3).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { startChecklist } from '@/features/checklists/start';
import { CHECKLIST_DISMISSALS, CHECKLISTS, dismissalId } from '@/features/checklists/tables';
import { starterTemplate } from '@/features/checklists/templates';
import { TASK_TABLES, TASKS } from '@/features/tasks/tables';
import { SyncEngine } from '@/lib/sync/engine';
import { LocalStore } from '@/lib/sync/local-store';
import { createSupabaseRemote } from '@/lib/sync/remote';
import type { SyncRow } from '@/lib/sync/types';

import { createTestDatabase } from '../sqlite';

const env = (...names: string[]) => names.map((n) => process.env[n]).find(Boolean);
const URL = env('API_URL');
const ANON_KEY = env('ANON_KEY', 'PUBLISHABLE_KEY');
const SERVICE_KEY = env('SERVICE_ROLE_KEY', 'SECRET_KEY');

jest.setTimeout(60_000);

if (!URL || !ANON_KEY || !SERVICE_KEY) {
  throw new Error('Set API_URL, ANON_KEY and SERVICE_ROLE_KEY from `pnpm supabase status -o env`.');
}

const admin = createClient(URL, SERVICE_KEY, { auth: { persistSession: false } });
const password = crypto.randomUUID();
let householdId = '';
const userIds: string[] = [];

type Device = {
  engine: SyncEngine;
  client: SupabaseClient;
  row(table: string, id: string): Promise<SyncRow | null>;
  goOffline(): void;
  goOnline(): Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 10_000) {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    if (await predicate()) return performance.now() - start;
    await sleep(10);
  }
  return null;
}

async function createDevice(email: string): Promise<Device> {
  const net = { online: true };
  const client = createClient(URL!, ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        net.online ? fetch(input, init) : Promise.reject(new TypeError('Network request failed')),
    },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const engine = new SyncEngine(
    new LocalStore(createTestDatabase(), [...TASK_TABLES, CHECKLISTS, CHECKLIST_DISMISSALS]),
    createSupabaseRemote(client),
    householdId,
  );
  await engine.open();
  const device: Device = {
    engine,
    client,
    async row(table, id) {
      const row = await engine.store.row(table, id);
      return row && !row.deleted_at ? row : null;
    },
    goOffline() {
      net.online = false;
      engine.stopRealtime();
    },
    async goOnline() {
      net.online = true;
      engine.startRealtime();
      await engine.sync();
      await waitUntil(async () => engine.getStatus().realtime === 'connected');
    },
  };
  await device.goOnline();
  return device;
}

let A: Device;
let B: Device;

beforeAll(async () => {
  const emails: string[] = [];
  for (const name of ['a', 'b']) {
    const { data, error } = await admin.auth.admin.createUser({
      email: `checklists-${name}-${crypto.randomUUID()}@example.test`,
      password,
      email_confirm: true,
    });
    if (error) throw error;
    emails.push(data.user.email!);
    userIds.push(data.user.id);
  }
  const { data: household, error } = await admin
    .from('households')
    .insert({
      name: 'Checklists harness',
      region: 'US',
      locale: 'en-US',
      unit_system: 'us_customary',
      timezone: 'America/New_York',
      week_start: 7,
    })
    .select()
    .single();
  if (error) throw error;
  householdId = household.id;
  const { error: membersError } = await admin
    .from('household_members')
    .insert(userIds.map((user_id) => ({ household_id: householdId, user_id, role: 'parent' })));
  if (membersError) throw membersError;

  A = await createDevice(emails[0]);
  B = await createDevice(emails[1]);
  await sleep(1500);
});

afterAll(() => {
  A?.engine.stop();
  B?.engine.stop();
});

it("shows a partner's started checklist and its tasks within 2 seconds (FR3-CHK-3)", async () => {
  const template = starterTemplate('checklist.newborn.first_weeks', 'US')!;
  const checklistId = crypto.randomUUID();
  const start = startChecklist(template, {
    checklistId,
    removed: new Set([template.items[0]!.id]),
    today: '2026-11-28',
    dueMonth: null,
  });
  await A.engine.insert(CHECKLISTS.name, checklistId, start.checklist);
  const taskIds: string[] = [];
  for (const values of start.tasks) {
    const id = crypto.randomUUID();
    taskIds.push(id);
    await A.engine.insert(TASKS.name, id, { ...values, notes: null, due_at: null });
  }
  await A.engine.sync();
  const ms = await waitUntil(async () => {
    if (!(await B.row(CHECKLISTS.name, checklistId))) return false;
    for (const id of taskIds) if (!(await B.row(TASKS.name, id))) return false;
    return true;
  }, 2_000);
  console.log(`a started checklist reached the partner in ${ms?.toFixed(0)} ms`);
  expect(ms).not.toBeNull();
  expect(await B.row(CHECKLISTS.name, checklistId)).toMatchObject({ started_by: userIds[0] });
});

it('keeps a dismissed suggestion hidden on both devices (FR3-CHK-2)', async () => {
  const templateId = 'checklist.newborn.home_routines';
  const id = dismissalId(householdId, templateId);
  await A.engine.insert(CHECKLIST_DISMISSALS.name, id, { template_id: templateId });
  await A.engine.sync();
  const ms = await waitUntil(
    async () => (await B.row(CHECKLIST_DISMISSALS.name, id)) !== null,
    2_000,
  );
  expect(ms).not.toBeNull();
});

it('writes one dismissal when both parents dismiss offline', async () => {
  const templateId = 'checklist.expecting.paperwork';
  const id = dismissalId(householdId, templateId);
  A.goOffline();
  B.goOffline();
  await A.engine.insert(CHECKLIST_DISMISSALS.name, id, { template_id: templateId });
  await B.engine.insert(CHECKLIST_DISMISSALS.name, id, { template_id: templateId });
  await A.goOnline();
  await B.goOnline();
  await A.engine.sync();

  const { data, error } = await admin
    .from('checklist_dismissals')
    .select('id')
    .eq('household_id', householdId)
    .eq('template_id', templateId);
  expect(error).toBeNull();
  expect(data).toHaveLength(1);
  for (const device of [A, B]) {
    expect(device.engine.getStatus()).toMatchObject({ pending: 0, rejected: 0 });
    expect(await device.row(CHECKLIST_DISMISSALS.name, id)).not.toBeNull();
  }
});

it("drops checklists from a parent's device when they're made a family member (SR3-L3)", async () => {
  const template = starterTemplate('checklist.expecting.hospital_bag', 'US')!;
  const checklistId = crypto.randomUUID();
  const start = startChecklist(template, {
    checklistId,
    removed: new Set(),
    today: '2026-11-28',
    dueMonth: null,
  });
  await A.engine.insert(CHECKLISTS.name, checklistId, start.checklist);
  await A.engine.sync();
  await B.engine.sync();
  expect(await B.row(CHECKLISTS.name, checklistId)).not.toBeNull();
  const dismissal = dismissalId(householdId, 'checklist.newborn.home_routines');
  expect(await B.row(CHECKLIST_DISMISSALS.name, dismissal)).not.toBeNull();

  // Another role needs Premium (change_member_role).
  const { error: tierError } = await admin
    .from('household_entitlements')
    .update({ tier: 'premium' })
    .eq('household_id', householdId);
  expect(tierError).toBeNull();
  B.goOffline();
  const { error } = await A.client.rpc('change_member_role', {
    household_id: householdId,
    user_id: userIds[1],
    role: 'family',
  });
  expect(error).toBeNull();
  const reconnected = performance.now();
  await B.goOnline();
  const ms = await waitUntil(
    async () =>
      (await B.row(CHECKLISTS.name, checklistId)) === null &&
      (await B.row(CHECKLIST_DISMISSALS.name, dismissal)) === null,
    30_000,
  );
  console.log(`demoted: checklists left the device ${ms?.toFixed(0)} ms after reconnecting`);
  expect(ms).not.toBeNull();
  expect(performance.now() - reconnected).toBeLessThan(30_000);
  await A.engine.sync();
  expect(await A.row(CHECKLISTS.name, checklistId)).not.toBeNull();
});
