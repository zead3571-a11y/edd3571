import express, { NextFunction, Request, Response } from 'express';
import {
  buildRelationalMigrationRows,
  verifyMigratedCounts,
  verifyMigrationIntegrity,
} from '../features/cloud/migrationVerifier.ts';
import type { EduflowBackupPayload } from '../data/storageAdapter.ts';
import {
  createUserScopedSupabaseClient,
  extractBearerToken,
  isServerSupabaseConfigured,
} from './supabaseClient.ts';
import { checkSupabaseConnectionHealth } from './supabaseHealth.ts';

export interface SupabaseAuthenticatedRequest extends Request {
  supabaseToken?: string;
  supabaseUserId?: string;
  eduflowUser?: {
    id: string;
    center_id: string;
    branch_id: string | null;
    role: string;
    name: string;
    email: string;
    teacher_id: string | null;
    student_id: string | null;
    guardian_id: string | null;
  };
}

export async function requireSupabaseJwt(
  req: SupabaseAuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  if (!isServerSupabaseConfigured()) {
    return res.status(503).json({
      ok: false,
      error:
        'ربط Supabase غير مُفعّل بعد في متغيرات بيئة الخادم (SUPABASE_URL / SUPABASE_ANON_KEY).',
    });
  }

  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'مطلوب رمز مصادقة صالح (Authorization: Bearer <token>) للوصول إلى البيانات السحابية.',
    });
  }

  try {
    const client = createUserScopedSupabaseClient(token);
    const { data: authData, error: authErr } = await client.auth.getUser(token);
    if (authErr || !authData.user) {
      return res.status(401).json({
        ok: false,
        error: 'جلسة المصادقة غير صالحة أو منتهية الصلاحية.',
      });
    }

    const { data: userRows, error: profileErr } = await client
      .from('users')
      .select('id, center_id, branch_id, role, name, email, teacher_id, student_id, guardian_id')
      .eq('auth_uid', authData.user.id)
      .limit(1);

    if (profileErr || !userRows || userRows.length === 0) {
      return res.status(403).json({
        ok: false,
        error: 'لا يوجد حساب EDUFLOW مرتبط بهذه الجلسة أو تم تعطيله.',
      });
    }

    req.supabaseToken = token;
    req.supabaseUserId = authData.user.id;
    req.eduflowUser = userRows[0];
    return next();
  } catch {
    return res.status(401).json({
      ok: false,
      error: 'تعذر التحقق من جلسة المصادقة السحابية.',
    });
  }
}

export function createCloudRouter() {
  const router = express.Router();

  router.get('/health', async (_req, res) => {
    const health = await checkSupabaseConnectionHealth();
    return res.status(health.ok ? 200 : 503).json({
      ...health,
      architecture: 'vite-express-supabase',
      branchModel: 'single_default_branch',
    });
  });

  router.get('/status', async (_req, res) => {
    const health = await checkSupabaseConnectionHealth();
    res.json({
      ok: true,
      configured: health.configured,
      jwksConfigured: health.jwksConfigured,
      authReachable: health.authReachable,
      dbReachable: health.dbReachable,
      schemaReady: health.schemaReady,
      mode: health.mode,
      architecture: 'vite-express-supabase',
      branchModel: 'single_default_branch',
    });
  });

  router.get('/me', requireSupabaseJwt, async (req: SupabaseAuthenticatedRequest, res: Response) => {
    try {
      const client = createUserScopedSupabaseClient(req.supabaseToken!);
      const user = req.eduflowUser!;
      const { data: branchRows } = await client
        .from('branches')
        .select('id, center_id, name, is_default, status')
        .eq('center_id', user.center_id)
        .eq('is_default', true)
        .limit(1);

      return res.json({
        ok: true,
        user: {
          id: user.id,
          centerId: user.center_id,
          branchId: branchRows?.[0]?.id || user.branch_id || `${user.center_id}:default`,
          role: user.role,
          name: user.name,
          email: user.email,
        },
        defaultBranch: branchRows?.[0] || null,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        error: 'تعذر قراءة بيانات الحساب السحابي.',
      });
    }
  });

  router.get(
    '/bootstrap',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const centerId = req.eduflowUser!.center_id;

        const [
          centersRes,
          branchesRes,
          studentsRes,
          teachersRes,
          groupsRes,
          sessionsRes,
          attendanceRes,
          invoicesRes,
          paymentsRes,
        ] = await Promise.all([
          client.from('centers').select('*').eq('id', centerId),
          client.from('branches').select('*').eq('center_id', centerId),
          client.from('students').select('*').eq('center_id', centerId),
          client.from('teachers').select('*').eq('center_id', centerId),
          client.from('groups').select('*').eq('center_id', centerId),
          client.from('sessions').select('*').eq('center_id', centerId),
          client.from('attendance_records').select('*').eq('center_id', centerId),
          client.from('invoices').select('*').eq('center_id', centerId),
          client.from('payments').select('*').eq('center_id', centerId),
        ]);

        return res.json({
          ok: true,
          centerId,
          collections: {
            centers: centersRes.data || [],
            branches: branchesRes.data || [],
            students: studentsRes.data || [],
            teachers: teachersRes.data || [],
            groups: groupsRes.data || [],
            sessions: sessionsRes.data || [],
            attendanceRecords: attendanceRes.data || [],
            invoices: invoicesRes.data || [],
            payments: paymentsRes.data || [],
          },
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'تعذر تحميل بيانات السنتر من قاعدة البيانات السحابية.',
        });
      }
    }
  );

  router.post(
    '/migrate-local',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        if (!['مالك', 'مدير'].includes(caller.role)) {
          return res.status(403).json({
            ok: false,
            error: 'صلاحية الترحيل السحابي للبيانات مقصورة على المالك أو المدير فقط.',
          });
        }

        const payload = req.body as Partial<EduflowBackupPayload> | undefined;
        if (!payload || payload.app !== 'EDUFLOW' || !payload.collections) {
          return res.status(400).json({
            ok: false,
            error: 'بيانات النسخة المحلية المرسلة للترحيل غير صالحة.',
          });
        }

        const requestedCenterId = payload.centerId || caller.center_id;
        if (requestedCenterId !== caller.center_id) {
          return res.status(403).json({
            ok: false,
            error: 'لا يمكن ترحيل بيانات تخص سنتراً آخر غير السنتر التابع لحسابك.',
          });
        }

        const integrity = verifyMigrationIntegrity(
          {
            centerId: caller.center_id,
            collections: payload.collections,
          },
          caller.center_id
        );
        if (!integrity.valid) {
          return res.status(422).json({
            ok: false,
            error: 'فشل فحص سلامة البيانات قبل الترحيل.',
            integrity,
          });
        }

        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const rows = buildRelationalMigrationRows(payload.collections, caller.center_id);

        const upsertStep = async (table: string, records: unknown[], onConflict = 'id') => {
          if (!records.length) return;
          const { error } = await client.from(table).upsert(records, { onConflict });
          if (error) {
            throw new Error(`UPSERT_${table}_FAILED`);
          }
        };

        if (rows.center) {
          await upsertStep('centers', [rows.center]);
        }
        await upsertStep('branches', rows.branches);
        await upsertStep('rooms', rows.rooms);
        await upsertStep('teachers', rows.teachers);
        await upsertStep('guardians', rows.guardians);
        await upsertStep('students', rows.students);
        await upsertStep('student_guardians', rows.student_guardians);
        await upsertStep('groups', rows.groups);
        await upsertStep('group_enrollments', rows.group_enrollments, 'group_id,student_id');
        await upsertStep('sessions', rows.sessions);
        await upsertStep('attendance_records', rows.attendance_records);
        await upsertStep('invoices', rows.invoices);
        await upsertStep('payments', rows.payments);
        await upsertStep('expenses', rows.expenses);
        await upsertStep('settlements', rows.settlements);
        await upsertStep('assessments', rows.assessments);
        await upsertStep('messages', rows.messages);

        const countTables = Object.keys(integrity.counts);
        const remoteCounts: Record<string, number> = {};
        for (const tbl of countTables) {
          const { count } = await client
            .from(tbl)
            .select('*', { count: 'exact', head: true })
            .eq('center_id', caller.center_id);
          remoteCounts[tbl] = count ?? 0;
        }

        const check = verifyMigratedCounts(integrity.counts, remoteCounts);
        return res.json({
          ok: check.verified,
          verified: check.verified,
          centerId: caller.center_id,
          expectedCounts: integrity.counts,
          remoteCounts,
          mismatches: check.mismatches,
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'تعذر إتمام ترحيل البيانات إلى Supabase. تأكد من تطبيق ملفات SQL وصلاحيات RLS.',
        });
      }
    }
  );

  router.get(
    '/rls-check',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        const client = createUserScopedSupabaseClient(req.supabaseToken!);

        const { data: visibleCenters } = await client.from('centers').select('id');
        const { data: visibleExpenses, error: expErr } = await client
          .from('expenses')
          .select('id')
          .limit(1);

        const crossTenantVisible = (visibleCenters || []).some(
          (c: { id: string }) => c.id !== caller.center_id && caller.role !== 'مدير المنصة'
        );

        return res.json({
          ok: !crossTenantVisible,
          centerId: caller.center_id,
          role: caller.role,
          tenantIsolated: !crossTenantVisible,
          expensesAccessible: !expErr && Array.isArray(visibleExpenses),
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'تعذر فحص سياسات RLS الحالية.',
        });
      }
    }
  );

  return router;
}
