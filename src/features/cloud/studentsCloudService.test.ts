import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DEFAULT_CENTER_ID } from '../../data/seedData';
import { createInitialCollections } from '../../data/storageAdapter';
import {
  alignPilotStudentsWithExistingRemote,
  applyRealtimeStudentEvent,
  buildPilotMigrationPayload,
  mapStudentToSupabaseRow,
  mapSupabaseRowToStudent,
  mergeRemoteStudentsIntoLocal,
} from './studentsCloudService';

test('Sprint 2 Cloud Students: bidirectional student mapping preserves non-migrated local fields', () => {
  const cols = createInitialCollections();
  const sample = cols.students[0];
  const row = mapStudentToSupabaseRow(sample, DEFAULT_CENTER_ID, `${DEFAULT_CENTER_ID}:default`);

  assert.equal(row.id, sample.id);
  assert.equal(row.center_id, DEFAULT_CENTER_ID);
  assert.equal(row.branch_id, `${DEFAULT_CENTER_ID}:default`);
  assert.equal(row.full_name, sample.name);
  assert.equal(row.parent_phone, sample.parentPhone);

  const editedRow = {
    ...row,
    full_name: 'طالب معدّل سحابياً',
    parent_phone: '01099887766',
    qr_token: 'QR-CLOUD-77',
    status: 'inactive',
  };

  const merged = mapSupabaseRowToStudent(editedRow, sample);
  assert.equal(merged.name, 'طالب معدّل سحابياً');
  assert.equal(merged.fullName, 'طالب معدّل سحابياً');
  assert.equal(merged.parentPhone, '01099887766');
  assert.equal(merged.parent.phone, '01099887766');
  assert.equal(merged.qrToken, 'QR-CLOUD-77');
  assert.equal(merged.status, 'inactive');
  // Non-migrated relational/billing fields stay intact on LocalStorage
  assert.deepEqual(merged.groupIds, sample.groupIds);
  assert.equal(merged.paymentStatus, sample.paymentStatus);
  assert.equal(merged.attendanceRate, sample.attendanceRate);

  // Remote student created on another device (no local copy yet) gets clean defaults
  const brandNew = mapSupabaseRowToStudent({
    id: 'st-remote-new',
    center_id: DEFAULT_CENTER_ID,
    branch_id: `${DEFAULT_CENTER_ID}:default`,
    code: 'S-202699',
    full_name: 'طالب من جهاز آخر',
    stage: 'الصف الثاني الثانوي',
    phone: '01122334455',
    parent_name: 'ولي أمر سحابي',
    parent_phone: '01011223344',
    status: 'active',
  });
  assert.deepEqual(brandNew.groupIds, []);
  assert.equal(brandNew.paymentStatus, 'pending');
  assert.equal(brandNew.lastAttendance, 'لم يحضر بعد');
});

test('Sprint 2 Pilot Migration: deduplicates students and aligns against remote (center_id, code) with zero duplicates', () => {
  const cols = createInitialCollections();
  const duplicateCols = {
    ...cols,
    students: [
      cols.students[0],
      cols.students[1],
      // Duplicate ID
      { ...cols.students[0] },
      // Different ID but same normalized code
      {
        ...cols.students[1],
        id: 'st-dup-by-code',
        code: ` ${cols.students[1].code.toLowerCase()} `,
      },
    ],
  };

  const pilot = buildPilotMigrationPayload(duplicateCols, DEFAULT_CENTER_ID);
  assert.equal(pilot.centerId, DEFAULT_CENTER_ID);
  assert.equal(pilot.defaultBranchId, `${DEFAULT_CENTER_ID}:default`);
  assert.equal(pilot.branches.length, 1);
  assert.equal(pilot.branches[0].is_default, true);
  assert.equal(pilot.students.length, 2);

  // Re-run alignment when remote already assigned a canonical ID for the same student code
  const aligned = alignPilotStudentsWithExistingRemote(pilot.students, [
    { id: 'st-canonical-remote-1', code: cols.students[0].code },
  ]);
  assert.equal(aligned.length, 2);
  assert.equal(aligned[0].id, 'st-canonical-remote-1');
  assert.equal(aligned[1].id, cols.students[1].id);
});

test('Sprint 2 Realtime Sync: idempotent INSERT, UPDATE, DELETE and merge keep single-copy state without touching other centers', () => {
  const cols = createInitialCollections();
  const baseStudents = [
    ...cols.students,
    {
      ...cols.students[0],
      id: 'st-other-center',
      centerId: 'center-other',
      code: 'S-OTHER-1',
    },
  ];

  const remoteInserted = {
    id: 'st-device-a-1',
    center_id: DEFAULT_CENTER_ID,
    branch_id: `${DEFAULT_CENTER_ID}:default`,
    code: 'S-888111',
    full_name: 'طالب الجهاز الأول',
    stage: 'الصف الثالث الثانوي',
    phone: '',
    parent_name: 'الأب الأول',
    parent_phone: '01012345678',
    status: 'active',
    notes: [],
  };

  // Apply INSERT twice (simulating reconnect / echo replay) -> zero duplicates
  const afterInsert1 = applyRealtimeStudentEvent(baseStudents, 'INSERT', remoteInserted, null);
  const afterInsert2 = applyRealtimeStudentEvent(afterInsert1, 'INSERT', remoteInserted, null);
  assert.equal(afterInsert2.filter((s) => s.id === 'st-device-a-1').length, 1);

  // Apply UPDATE
  const afterUpdate = applyRealtimeStudentEvent(
    afterInsert2,
    'UPDATE',
    { ...remoteInserted, full_name: 'طالب الجهاز الأول - محدّث', status: 'inactive' },
    null
  );
  const updatedSt = afterUpdate.find((s) => s.id === 'st-device-a-1');
  assert.equal(updatedSt?.name, 'طالب الجهاز الأول - محدّث');
  assert.equal(updatedSt?.status, 'inactive');

  // Apply DELETE
  const afterDelete = applyRealtimeStudentEvent(afterUpdate, 'DELETE', null, { id: 'st-device-a-1' });
  assert.equal(afterDelete.some((s) => s.id === 'st-device-a-1'), false);

  // Merge remote replaces only activeCenterId and keeps other center untouched
  const merged = mergeRemoteStudentsIntoLocal(afterUpdate, [remoteInserted], DEFAULT_CENTER_ID);
  assert.equal(merged.filter((s) => s.centerId === DEFAULT_CENTER_ID).length, 1);
  assert.equal(merged.some((s) => s.id === 'st-other-center'), true);
});

test('Sprint 2 Security Audit: new cloud student, center, and pilot-migrate endpoints fail closed (503 / 401)', async () => {
  process.env.EDUFLOW_SKIP_SERVER_LISTEN = '1';
  const { createEduflowApp } = await import('../../../server.ts');

  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevPub = process.env.SUPABASE_PUBLISHABLE_KEY;
  const prevJwks = process.env.SUPABASE_JWKS_URL;
  const prevViteUrl = process.env.VITE_SUPABASE_URL;
  const prevViteAnon = process.env.VITE_SUPABASE_ANON_KEY;
  const prevVitePub = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_PUBLISHABLE_KEY;
  delete process.env.SUPABASE_JWKS_URL;
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  const app = createEduflowApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const endpoints = [
    ['POST', '/api/cloud/claim-center'],
    ['GET', '/api/cloud/centers'],
    ['POST', '/api/cloud/branches/ensure-default'],
    ['GET', '/api/cloud/students'],
    ['POST', '/api/cloud/students'],
    ['PATCH', '/api/cloud/students/st-1'],
    ['POST', '/api/cloud/pilot-migrate'],
  ] as const;

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    for (const [method, endpoint] of endpoints) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      });
      assert.equal(res.status, 503, `Expected 503 for unconfigured ${method} ${endpoint}`);
    }

    process.env.SUPABASE_URL = 'http://127.0.0.1:9';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example_placeholder';

    for (const [method, endpoint] of endpoints) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${endpoint}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    else delete process.env.SUPABASE_URL;
    if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
    else delete process.env.SUPABASE_ANON_KEY;
    if (prevPub !== undefined) process.env.SUPABASE_PUBLISHABLE_KEY = prevPub;
    else delete process.env.SUPABASE_PUBLISHABLE_KEY;
    if (prevJwks !== undefined) process.env.SUPABASE_JWKS_URL = prevJwks;
    else delete process.env.SUPABASE_JWKS_URL;
    if (prevViteUrl !== undefined) process.env.VITE_SUPABASE_URL = prevViteUrl;
    else delete process.env.VITE_SUPABASE_URL;
    if (prevViteAnon !== undefined) process.env.VITE_SUPABASE_ANON_KEY = prevViteAnon;
    else delete process.env.VITE_SUPABASE_ANON_KEY;
    if (prevVitePub !== undefined) process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevVitePub;
    else delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  }
});
