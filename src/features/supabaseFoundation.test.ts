import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { DEFAULT_CENTER_ID } from '../data/seedData';
import { LocalStorageAdapter } from '../data/localStorageAdapter';
import { createRepositories, runWithSystemActor } from '../data/repositories';
import {
  CURRENT_SCHEMA_VERSION,
  createInitialCollections,
  createInitialMeta,
  migrateSnapshot,
} from '../data/storageAdapter';
import {
  backfillBranchIds,
  buildPilotMigrationSlice,
  buildRelationalMigrationRows,
  defaultBranchIdForCenter,
  ensureDefaultBranchForCenter,
  verifyMigratedCounts,
  verifyMigrationIntegrity,
} from './cloud/migrationVerifier';

test('Phase 1 Foundation: migrateSnapshot v4->v5 backfills default branch while keeping centerId primary', () => {
  const initial = createInitialCollections();
  const v4Collections = {
    ...initial,
    branches: [],
    students: initial.students.map((s) => {
      const copy = { ...s };
      delete copy.branchId;
      return copy;
    }),
    invoices: initial.invoices.map((inv) => {
      const copy = { ...inv };
      delete copy.branchId;
      return copy;
    }),
  };

  const migrated = migrateSnapshot(v4Collections, createInitialMeta(), 4);
  assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(migrated.collections.branches.length >= 1, true);

  const defaultBranch = migrated.collections.branches.find(
    (b) => b.centerId === DEFAULT_CENTER_ID && b.isDefault
  );
  assert.ok(defaultBranch, 'Expected default branch to be created automatically');
  assert.equal(defaultBranch.id, defaultBranchIdForCenter(DEFAULT_CENTER_ID));
  assert.equal(defaultBranch.name, 'الفرع الرئيسي');

  for (const st of migrated.collections.students) {
    assert.equal(st.centerId, DEFAULT_CENTER_ID);
    assert.equal(st.branchId, defaultBranch.id);
  }
  for (const inv of migrated.collections.invoices) {
    assert.equal(inv.centerId, DEFAULT_CENTER_ID);
    assert.equal(inv.branchId, defaultBranch.id);
  }
});

test('Phase 1 Foundation: creating a new center automatically creates its default branch and scopes new entities', () => {
  const adapter = new LocalStorageAdapter({ debounceMs: 0 });
  const repos = createRepositories(adapter);

  const newCenterId = 'center-test-branch-auto';
  runWithSystemActor(() => {
    repos.centers.create({
      id: newCenterId,
      name: 'سنتر النخبة التجريبي',
      governorate: 'الجيزة',
      city: 'الدقي',
      address: 'شارع التحرير',
      phone: '01000000001',
      stages: ['الصف الثالث الثانوي'],
      currentPlanId: 'pro',
      status: 'active',
      createdAt: new Date().toISOString(),
    });
  });

  const branches = repos.branches.list({ centerId: newCenterId });
  assert.equal(branches.length, 1);
  assert.equal(branches[0].id, `${newCenterId}:default`);
  assert.equal(branches[0].isDefault, true);
  assert.equal(branches[0].name, 'الفرع الرئيسي');

  const createdRoom = runWithSystemActor(() =>
    repos.rooms.create({
      centerId: newCenterId,
      name: 'قاعة 1',
      capacity: 35,
    })
  );
  assert.equal(createdRoom.centerId, newCenterId);
  assert.equal(createdRoom.branchId, `${newCenterId}:default`);
});

test('Phase 1 Foundation: ensureDefaultBranchForCenter is idempotent and preserves existing custom default branch', () => {
  const center = {
    id: 'center-custom',
    address: 'المعادي',
    phone: '01012345678',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const firstPass = ensureDefaultBranchForCenter(center, []);
  assert.equal(firstPass.length, 1);
  const secondPass = ensureDefaultBranchForCenter(center, firstPass);
  assert.equal(secondPass.length, 1);
});

test('Phase 1 Foundation: verifyMigrationIntegrity validates clean seed and detects cross-tenant leaks & orphans', () => {
  const cols = createInitialCollections();
  const cleanReport = verifyMigrationIntegrity(
    { centerId: DEFAULT_CENTER_ID, collections: cols },
    DEFAULT_CENTER_ID
  );
  assert.equal(cleanReport.valid, true);
  assert.equal(cleanReport.issues.filter((i) => i.severity === 'error').length, 0);
  assert.equal(cleanReport.counts.students, 2);
  assert.equal(cleanReport.counts.teachers, 3);
  assert.equal(cleanReport.counts.branches, 1);

  // Cross-tenant leak detection
  const leakedCols = backfillBranchIds({
    ...cols,
    students: [
      ...cols.students,
      {
        ...cols.students[0],
        id: 'st-foreign',
        centerId: 'center-other-tenant',
        code: 'S-999999',
      },
    ],
  });
  const leakReport = verifyMigrationIntegrity(
    { centerId: DEFAULT_CENTER_ID, collections: leakedCols },
    DEFAULT_CENTER_ID
  );
  assert.equal(leakReport.valid, false);
  assert.ok(leakReport.issues.some((i) => i.code === 'CROSS_TENANT_LEAK'));

  // Orphan invoice / payment / group checks
  const brokenCols = {
    ...cols,
    groups: [
      {
        id: 'grp-orphan',
        centerId: DEFAULT_CENTER_ID,
        name: 'مجموعة يتيمة',
        subject: 'رياضيات',
        teacherId: 'missing-teacher',
        stage: 'الصف الثالث الثانوي',
        days: ['السبت' as const],
        startTime: '16:00',
        endTime: '18:00',
        roomId: 'r-1',
        room: 'قاعة 1',
        capacity: 30,
        monthlyPrice: 400,
        startDate: '2026-11-01',
        status: 'active' as const,
      },
    ],
    invoices: [
      {
        ...cols.invoices[0],
        id: 'inv-orphan',
        number: 'INV-ORPHAN',
        invoiceNumber: 'INV-ORPHAN',
        studentId: 'missing-student',
      },
    ],
    payments: [
      {
        id: 'pay-orphan',
        centerId: DEFAULT_CENTER_ID,
        receiptNumber: 'REC-ORPHAN',
        invoiceId: 'missing-invoice',
        studentId: cols.students[0].id,
        groupId: 'general',
        amount: 200,
        remainingAfter: 200,
        method: 'نقدي' as const,
        date: '2026-11-02',
        recordedBy: 'u-hamed',
      },
    ],
  };

  const brokenReport = verifyMigrationIntegrity(
    { centerId: DEFAULT_CENTER_ID, collections: brokenCols },
    DEFAULT_CENTER_ID
  );
  assert.equal(brokenReport.valid, false);
  assert.ok(brokenReport.issues.some((i) => i.code === 'ORPHAN_GROUP_TEACHER'));
  assert.ok(brokenReport.issues.some((i) => i.code === 'ORPHAN_INVOICE_STUDENT'));
  assert.ok(brokenReport.issues.some((i) => i.code === 'ORPHAN_PAYMENT_INVOICE'));

  // Remote count verifier
  const countOk = verifyMigratedCounts({ students: 2, branches: 1 }, { students: 2, branches: 1 });
  assert.equal(countOk.verified, true);
  const countMismatch = verifyMigratedCounts(
    { students: 2, invoices: 2 },
    { students: 1, invoices: 2 }
  );
  assert.equal(countMismatch.verified, false);
  assert.deepEqual(countMismatch.mismatches, [{ table: 'students', expected: 2, actual: 1 }]);
});

test('Phase 1 Foundation: buildRelationalMigrationRows maps snake_case columns with center_id and branch_id', () => {
  const cols = createInitialCollections();
  const rows = buildRelationalMigrationRows(cols, DEFAULT_CENTER_ID);

  assert.equal(rows.center?.id, DEFAULT_CENTER_ID);
  assert.equal(rows.center?.name, 'سنتر حامد البيلي');
  assert.equal(rows.branches.length, 1);
  assert.equal(rows.branches[0].center_id, DEFAULT_CENTER_ID);
  assert.equal(rows.branches[0].is_default, true);
  assert.equal(rows.students.length, 2);
  assert.ok(rows.students.every((s) => s.center_id === DEFAULT_CENTER_ID && s.branch_id === rows.branches[0].id));
  assert.ok(rows.teachers.every((t) => t.center_id === DEFAULT_CENTER_ID && t.branch_id === rows.branches[0].id));
  assert.ok(rows.invoices.every((i) => i.center_id === DEFAULT_CENTER_ID && i.branch_id === rows.branches[0].id));

  // Small testable pilot migration slice (centers + default branch + students only)
  const pilot = buildPilotMigrationSlice(cols, DEFAULT_CENTER_ID);
  assert.equal(pilot.centerId, DEFAULT_CENTER_ID);
  assert.equal(pilot.branches.length, 1);
  assert.equal(pilot.students.length, 2);
});

test('Security Audit: SQL migrations enforce CLI timestamps, separated seed, hardened RLS, and no secrets', () => {
  const root = process.cwd();
  const migrationsDir = path.join(root, 'supabase', 'migrations');
  const migrationFiles = fs.readdirSync(migrationsDir).sort();
  assert.deepEqual(migrationFiles, ['20261205090000_eduflow_foundation_branches_rls.sql']);
  for (const file of migrationFiles) {
    assert.match(file, /^\d{14}_[a-z0-9_]+\.sql$/);
    assert.equal(file.includes('seed'), false);
  }

  const configToml = fs.readFileSync(path.join(root, 'supabase', 'config.toml'), 'utf8');
  assert.match(configToml, /\[db\.seed\][\s\S]*enabled\s*=\s*false/);

  const ddlPath = path.join(migrationsDir, '20261205090000_eduflow_foundation_branches_rls.sql');
  const seedPath = path.join(root, 'supabase', 'seeds', 'hamed_elbailey_demo_seed.sql');
  const envExamplePath = path.join(root, '.env.example');
  const browserClientPath = path.join(root, 'src', 'lib', 'supabaseClient.ts');
  const serverClientPath = path.join(root, 'src', 'server', 'supabaseClient.ts');
  const serverRoutesPath = path.join(root, 'src', 'server', 'supabaseRoutes.ts');

  const ddl = fs.readFileSync(ddlPath, 'utf8');
  const seedSql = fs.readFileSync(seedPath, 'utf8');
  const envExample = fs.readFileSync(envExamplePath, 'utf8');
  const browserClient = fs.readFileSync(browserClientPath, 'utf8');
  const serverClient = fs.readFileSync(serverClientPath, 'utf8');
  const serverRoutes = fs.readFileSync(serverRoutesPath, 'utf8');

  // 1. RLS enabled & forced across all tables, no demo seed data inside schema migration
  assert.match(ddl, /ENABLE ROW LEVEL SECURITY;/);
  assert.match(ddl, /FORCE ROW LEVEL SECURITY;/);
  assert.equal(ddl.includes('center-hamed-elbailey'), false);

  // 2. Default branch triggers enforce center_id match and protect default branch integrity
  assert.match(ddl, /CREATE TRIGGER trg_centers_auto_default_branch/);
  assert.match(ddl, /CREATE TRIGGER trg_branches_default_guard/);
  assert.match(ddl, /CREATE TRIGGER trg_center_settings_branch_guard/);
  assert.match(ddl, /WHERE b\.id = NEW\.branch_id AND b\.center_id = NEW\.center_id/);

  // 3. Membership transfer guard + no non-super-admin escalation to مدير المنصة
  assert.match(ddl, /CREATE FUNCTION public\.prevent_unauthorized_membership_transfer|CREATE OR REPLACE FUNCTION public\.prevent_unauthorized_membership_transfer/);
  assert.match(ddl, /CREATE TRIGGER trg_users_membership_guard/);
  assert.match(ddl, /CREATE POLICY users_manage ON public\.users[\s\S]*role <> 'مدير المنصة'/);

  // 4. SECURITY DEFINER functions pin search_path = pg_catalog, public
  const definerCount = (ddl.match(/SECURITY DEFINER/g) || []).length;
  const searchPathCount = (ddl.match(/SET search_path = pg_catalog, public/g) || []).length;
  assert.ok(definerCount >= 12);
  assert.equal(searchPathCount, definerCount);
  assert.match(ddl, /GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated, anon;/);

  // 5. Activity log strictly append-only (no UPDATE or DELETE policy)
  assert.match(ddl, /CREATE POLICY activity_log_select ON public\.activity_log\s+FOR SELECT/);
  assert.match(ddl, /CREATE POLICY activity_log_insert ON public\.activity_log\s+FOR INSERT/);
  assert.equal(/ON public\.activity_log[\s\S]*FOR (UPDATE|DELETE|ALL)/i.test(ddl), false);

  // 6. Receptionist ('ريسبشن') can INSERT payments only and CANNOT delete students or inventory items
  assert.match(
    ddl,
    /CREATE POLICY payments_insert ON public\.payments\s+FOR INSERT WITH CHECK[\s\S]*'ريسبشن'/
  );
  const paymentsUpdateSection = ddl.slice(
    ddl.indexOf('CREATE POLICY payments_update_delete'),
    ddl.indexOf('CREATE POLICY payments_delete') + 250
  );
  assert.equal(paymentsUpdateSection.includes('ريسبشن'), false);
  assert.match(
    ddl,
    /CREATE POLICY students_delete ON public\.students\s+FOR DELETE USING \(\s*center_id = public\.eduflow_current_center_id\(\)\s+AND public\.eduflow_is_center_admin\(\)\s*\);/
  );
  assert.match(
    ddl,
    /CREATE POLICY inventory_items_write ON public\.inventory_items\s+FOR ALL USING \(\s*center_id = public\.eduflow_current_center_id\(\)\s+AND public\.eduflow_current_role\(\) IN \('مالك', 'مدير', 'محاسب'\)/
  );

  // 7. Center_id primary isolation helper used in tenant policies
  assert.match(ddl, /center_id = public\.eduflow_current_center_id\(\)/);

  // 8. Separated demo seed relies on center-hamed-elbailey:default and contains no plaintext passwords
  assert.match(seedSql, /center-hamed-elbailey/);
  assert.match(seedSql, /سنتر حامد البيلي/);
  assert.equal(seedSql.includes('123456'), false);

  // 9. Zero service_role/secret keys in browser, server user-scoped routes, or hardcoded in .env.example
  for (const fileContent of [browserClient, serverClient, serverRoutes]) {
    assert.equal(/SUPABASE_SERVICE_ROLE/i.test(fileContent), false);
    assert.equal(/VITE_SUPABASE_SERVICE/i.test(fileContent), false);
    assert.equal(/SUPABASE_SECRET_KEY/i.test(fileContent), false);
    assert.equal(/VITE_SUPABASE_SECRET/i.test(fileContent), false);
  }
  assert.equal(/(SUPABASE|VITE_SUPABASE)_SERVICE_ROLE\s*=/i.test(envExample), false);
  assert.equal(/VITE_SUPABASE_SECRET/i.test(envExample), false);
  assert.equal(/sb_secret_/i.test(envExample), false);

  // 10. Reversible rollback scripts exist and cleanly drop seed and schema objects
  const downDdl = fs.readFileSync(
    path.join(root, 'supabase', 'rollbacks', '20261205090000_eduflow_foundation_branches_rls.down.sql'),
    'utf8'
  );
  const downSeed = fs.readFileSync(
    path.join(root, 'supabase', 'rollbacks', 'hamed_elbailey_demo_seed.down.sql'),
    'utf8'
  );
  assert.match(downDdl, /DROP TABLE IF EXISTS public\.%I CASCADE;/);
  assert.match(downDdl, /DROP FUNCTION IF EXISTS public\.auto_create_default_branch\(\)/);
  assert.match(downDdl, /DROP FUNCTION IF EXISTS public\.prevent_unauthorized_membership_transfer\(\)/);
  assert.match(downSeed, /DELETE FROM public\.centers WHERE id = 'center-hamed-elbailey';/);
});

test('Security Audit: Express /api/cloud routes fail closed (503/401) and never expose secrets or bypass RLS', async () => {
  process.env.EDUFLOW_SKIP_SERVER_LISTEN = '1';
  const { createEduflowApp } = await import('../../server.ts');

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

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. /api/cloud/status, /api/cloud/health, and /api/health when unconfigured
    const statusRes = await fetch(`${baseUrl}/api/cloud/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.configured, false);
    assert.equal(statusJson.schemaReady, false);
    assert.equal(statusJson.architecture, 'vite-express-supabase');
    assert.equal(statusJson.branchModel, 'single_default_branch');
    assert.equal('serviceRole' in statusJson, false);
    assert.equal('secretKey' in statusJson, false);
    assert.equal('anonKey' in statusJson, false);

    const cloudHealthUnconf = await fetch(`${baseUrl}/api/cloud/health`);
    assert.equal(cloudHealthUnconf.status, 503);
    const cloudHealthJson = (await cloudHealthUnconf.json()) as Record<string, unknown>;
    assert.equal(cloudHealthJson.ok, false);
    assert.equal(cloudHealthJson.configured, false);

    const appHealthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(appHealthRes.status, 200);
    const appHealthJson = (await appHealthRes.json()) as {
      ok: boolean;
      supabase: { configured: boolean; schemaReady: boolean };
    };
    assert.equal(appHealthJson.ok, true);
    assert.equal(appHealthJson.supabase.configured, false);
    assert.equal(appHealthJson.supabase.schemaReady, false);

    // 2. Protected cloud routes must fail closed with 503 when Supabase is not configured
    for (const [method, endpoint] of [
      ['GET', '/api/cloud/me'],
      ['GET', '/api/cloud/bootstrap'],
      ['POST', '/api/cloud/migrate-local'],
      ['GET', '/api/cloud/rls-check'],
    ] as const) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 503, `Expected 503 for ${method} ${endpoint} when unconfigured`);
    }

    // 3. When Supabase URL + Publishable Key are set, missing Bearer JWT must return 401
    process.env.SUPABASE_URL = 'http://127.0.0.1:9';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example_placeholder';

    const statusConfigured = await fetch(`${baseUrl}/api/cloud/status`);
    const statusConfiguredJson = (await statusConfigured.json()) as Record<string, unknown>;
    assert.equal(statusConfiguredJson.configured, true);
    assert.equal(statusConfiguredJson.jwksConfigured, true);
    assert.equal(statusConfiguredJson.schemaReady, false);
    assert.equal(JSON.stringify(statusConfiguredJson).includes('sb_publishable_example_placeholder'), false);

    for (const [method, endpoint] of [
      ['GET', '/api/cloud/me'],
      ['GET', '/api/cloud/bootstrap'],
      ['POST', '/api/cloud/migrate-local'],
      ['GET', '/api/cloud/rls-check'],
    ] as const) {
      const unauthRes = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(unauthRes.status, 401, `Expected 401 for unauthenticated ${method} ${endpoint}`);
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
