import express, { NextFunction, Request, Response } from 'express';
import {
  buildRelationalMigrationRows,
  defaultBranchIdForCenter,
  verifyMigratedCounts,
  verifyMigrationIntegrity,
} from '../features/cloud/migrationVerifier.ts';
import {
  alignPilotStudentsWithExistingRemote,
  buildPilotMigrationPayload,
  mapStudentToSupabaseRow,
  SupabaseStudentRow,
} from '../features/cloud/studentsCloudService.ts';
import type { EduflowBackupPayload, EntityCollectionsMap } from '../data/storageAdapter.ts';
import type { Student } from '../types/eduflow.ts';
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
      const [{ data: branchRows }, { data: centerRows }] = await Promise.all([
        client
          .from('branches')
          .select('id, center_id, name, is_default, status, address, phone, created_at')
          .eq('center_id', user.center_id)
          .order('is_default', { ascending: false }),
        client.from('centers').select('*').eq('id', user.center_id).limit(1),
      ]);

      const defaultBranch =
        (branchRows || []).find((b) => b.is_default) || (branchRows || [])[0] || null;

      return res.json({
        ok: true,
        user: {
          id: user.id,
          centerId: user.center_id,
          branchId: defaultBranch?.id || user.branch_id || defaultBranchIdForCenter(user.center_id),
          role: user.role,
          name: user.name,
          email: user.email,
        },
        center: centerRows?.[0] || null,
        defaultBranch,
        branches: branchRows || [],
      });
    } catch {
      return res.status(500).json({
        ok: false,
        error: 'تعذر قراءة بيانات الحساب السحابي.',
      });
    }
  });

  router.get(
    '/centers',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const [{ data: centers, error: cErr }, { data: branches, error: bErr }] =
          await Promise.all([
            client.from('centers').select('*').order('created_at', { ascending: true }),
            client
              .from('branches')
              .select('*')
              .eq('center_id', caller.center_id)
              .order('is_default', { ascending: false }),
          ]);

        if (cErr || bErr) {
          return res.status(403).json({
            ok: false,
            error: 'تعذر قراءة بيانات السنتر والفروع تحت صلاحيات RLS الحالية.',
          });
        }

        const defaultBranch =
          (branches || []).find((b) => b.is_default) || (branches || [])[0] || null;

        return res.json({
          ok: true,
          centerId: caller.center_id,
          defaultBranchId: defaultBranch?.id || defaultBranchIdForCenter(caller.center_id),
          centers: centers || [],
          branches: branches || [],
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'تعذر تحميل السنتر والفروع من Supabase.',
        });
      }
    }
  );

  router.post(
    '/branches/ensure-default',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        if (!['مالك', 'مدير'].includes(caller.role)) {
          return res.status(403).json({
            ok: false,
            error: 'إدارة الفروع مقصورة على المالك أو المدير فقط.',
          });
        }
        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const { data: existing } = await client
          .from('branches')
          .select('*')
          .eq('center_id', caller.center_id)
          .order('is_default', { ascending: false });

        const currentDefault = (existing || []).find((b) => b.is_default);
        if (currentDefault) {
          return res.json({ ok: true, branch: currentDefault, created: false });
        }

        const fallbackId = defaultBranchIdForCenter(caller.center_id);
        const { data: created, error: createErr } = await client
          .from('branches')
          .insert({
            id: fallbackId,
            center_id: caller.center_id,
            name: 'الفرع الرئيسي',
            is_default: true,
            status: 'active',
          })
          .select('*')
          .single();

        if (createErr || !created) {
          return res.status(400).json({
            ok: false,
            error: 'تعذر إنشاء الفرع الرئيسي الافتراضي لهذا السنتر.',
          });
        }

        return res.status(201).json({ ok: true, branch: created, created: true });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'حدث خطأ أثناء التحقق من الفرع الافتراضي.',
        });
      }
    }
  );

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

  router.get(
    '/students',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const [{ data: studentRows, error: stErr }, { data: branchRows }] = await Promise.all([
          client
            .from('students')
            .select('*')
            .eq('center_id', caller.center_id)
            .order('created_at', { ascending: false }),
          client
            .from('branches')
            .select('id, is_default')
            .eq('center_id', caller.center_id)
            .eq('is_default', true)
            .limit(1),
        ]);

        if (stErr) {
          return res.status(403).json({
            ok: false,
            error: 'تعذر قراءة قائمة الطلاب من Supabase تحت صلاحيات RLS الحالية.',
          });
        }

        return res.json({
          ok: true,
          centerId: caller.center_id,
          defaultBranchId: branchRows?.[0]?.id || defaultBranchIdForCenter(caller.center_id),
          students: (studentRows || []) as SupabaseStudentRow[],
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'تعذر جلب بيانات الطلاب من الخادم السحابي.',
        });
      }
    }
  );

  router.post(
    '/students',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        if (!['مالك', 'مدير', 'ريسبشن'].includes(caller.role)) {
          return res.status(403).json({
            ok: false,
            error: 'إضافة الطلاب متاحة فقط للمالك أو المدير أو السكرتارية.',
          });
        }

        const body = (req.body || {}) as Partial<Student> & {
          fullName?: string;
          centerId?: string;
          branchId?: string;
        };

        if (body.centerId && body.centerId !== caller.center_id) {
          return res.status(403).json({
            ok: false,
            error: 'ممنوع إنشاء طالب داخل سنتر آخر غير السنتر التابع لحسابك.',
          });
        }

        const fullName = (body.fullName || body.name || '').trim();
        const stage = (body.stage || '').trim();
        if (fullName.length < 2 || !stage) {
          return res.status(400).json({
            ok: false,
            error: 'اسم الطالب والمرحلة الدراسية حقول مطلوبة.',
          });
        }

        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const { data: branchRows } = await client
          .from('branches')
          .select('id, is_default')
          .eq('center_id', caller.center_id);

        const allowedBranchIds = new Set((branchRows || []).map((b) => b.id));
        const defaultBranchId =
          (branchRows || []).find((b) => b.is_default)?.id ||
          defaultBranchIdForCenter(caller.center_id);

        if (body.branchId && allowedBranchIds.size > 0 && !allowedBranchIds.has(body.branchId)) {
          return res.status(403).json({
            ok: false,
            error: 'الفرع المحدد لا ينتمي إلى هذا السنتر.',
          });
        }

        const branchId = body.branchId || defaultBranchId;
        const { data: existingCodes } = await client
          .from('students')
          .select('code')
          .eq('center_id', caller.center_id);

        const usedCodes = new Set(
          (existingCodes || []).map((r: { code: string }) => r.code.trim().toUpperCase())
        );

        let code = (body.code || '').trim().toUpperCase();
        if (!code) {
          let seq = 100100 + usedCodes.size + 1;
          while (usedCodes.has(`S-${seq}`)) {
            seq += 1;
          }
          code = `S-${seq}`;
        }

        const studentId =
          typeof body.id === 'string' && body.id.trim()
            ? body.id.trim()
            : `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

        const row = mapStudentToSupabaseRow(
          {
            id: studentId,
            centerId: caller.center_id,
            branchId,
            code,
            name: fullName,
            fullName,
            stage,
            phone: body.phone || '',
            parentName: body.parent?.name || body.parentName || '',
            parentPhone: body.parent?.phone || body.parentPhone || '',
            parent: {
              name: body.parent?.name || body.parentName || '',
              phone: body.parent?.phone || body.parentPhone || '',
            },
            groupIds: [],
            monthlyFee: body.monthlyFee ?? 400,
            standingDiscount: body.standingDiscount ?? 0,
            monthlyFeeOverride: body.monthlyFeeOverride,
            paymentStatus: 'pending',
            lastAttendance: 'لم يحضر بعد',
            attendanceRate: 100,
            status: body.status === 'inactive' ? 'inactive' : 'active',
            qrToken: body.qrToken,
            qrGeneratedAt: body.qrGeneratedAt,
            notes: Array.isArray(body.notes) ? body.notes : [],
            createdAt: body.createdAt || new Date().toISOString(),
          },
          caller.center_id,
          branchId
        );

        const { data: inserted, error: insertErr } = await client
          .from('students')
          .insert(row)
          .select('*')
          .single();

        if (insertErr || !inserted) {
          return res.status(400).json({
            ok: false,
            error: 'تعذر حفظ بيانات الطالب في Supabase. تحقق من عدم تكرار الكود وصلاحيات RLS.',
          });
        }

        return res.status(201).json({
          ok: true,
          student: inserted as SupabaseStudentRow,
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'حدث خطأ أثناء إنشاء الطالب على الخادم السحابي.',
        });
      }
    }
  );

  router.patch(
    '/students/:id',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        if (!['مالك', 'مدير', 'ريسبشن'].includes(caller.role)) {
          return res.status(403).json({
            ok: false,
            error: 'تعديل بيانات الطلاب متاح فقط للمالك أو المدير أو السكرتارية.',
          });
        }

        const studentId = (req.params.id || '').trim();
        if (!studentId) {
          return res.status(400).json({ ok: false, error: 'معرّف الطالب مطلوب.' });
        }

        const body = (req.body || {}) as Partial<Student> & {
          fullName?: string;
          centerId?: string;
        };

        if (body.centerId && body.centerId !== caller.center_id) {
          return res.status(403).json({
            ok: false,
            error: 'ممنوع نقل الطالب أو تعديل بيانات سنتر آخر.',
          });
        }

        const patch: Record<string, unknown> = {};
        if (typeof body.fullName === 'string' || typeof body.name === 'string') {
          const nextName = (body.fullName || body.name || '').trim();
          if (nextName.length < 2) {
            return res.status(400).json({ ok: false, error: 'اسم الطالب غير صالح.' });
          }
          patch.full_name = nextName;
        }
        if (typeof body.stage === 'string' && body.stage.trim()) {
          patch.stage = body.stage.trim();
        }
        if (typeof body.phone === 'string') {
          patch.phone = body.phone.trim();
        }
        if (typeof body.parentName === 'string' || typeof body.parent?.name === 'string') {
          patch.parent_name = (body.parent?.name ?? body.parentName ?? '').trim();
        }
        if (typeof body.parentPhone === 'string' || typeof body.parent?.phone === 'string') {
          patch.parent_phone = (body.parent?.phone ?? body.parentPhone ?? '').trim();
        }
        if (typeof body.monthlyFee === 'number') {
          patch.monthly_fee = body.monthlyFee;
        }
        if (typeof body.standingDiscount === 'number') {
          patch.standing_discount = body.standingDiscount;
        }
        if (body.monthlyFeeOverride === null || typeof body.monthlyFeeOverride === 'number') {
          patch.monthly_fee_override = body.monthlyFeeOverride;
        }
        if (body.status === 'active' || body.status === 'inactive') {
          patch.status = body.status;
        }
        if (body.qrToken === null || typeof body.qrToken === 'string') {
          patch.qr_token = body.qrToken;
        }
        if (body.qrGeneratedAt === null || typeof body.qrGeneratedAt === 'string') {
          patch.qr_generated_at = body.qrGeneratedAt;
        }
        if (Array.isArray(body.notes)) {
          patch.notes = body.notes;
        }

        if (Object.keys(patch).length === 0) {
          return res.status(400).json({
            ok: false,
            error: 'لم يتم إرسال حقول صالحة لتعديل الطالب.',
          });
        }

        const client = createUserScopedSupabaseClient(req.supabaseToken!);
        const { data: updated, error: updateErr } = await client
          .from('students')
          .update(patch)
          .eq('id', studentId)
          .eq('center_id', caller.center_id)
          .select('*')
          .maybeSingle();

        if (updateErr) {
          return res.status(403).json({
            ok: false,
            error: 'تعذر تعديل بيانات الطالب في Supabase.',
          });
        }
        if (!updated) {
          return res.status(404).json({
            ok: false,
            error: 'الطالب غير موجود في هذا السنتر أو لا تملك صلاحية الوصول إليه.',
          });
        }

        return res.json({
          ok: true,
          student: updated as SupabaseStudentRow,
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'حدث خطأ أثناء تحديث بيانات الطالب السحابية.',
        });
      }
    }
  );

  router.post(
    '/pilot-migrate',
    requireSupabaseJwt,
    async (req: SupabaseAuthenticatedRequest, res: Response) => {
      try {
        const caller = req.eduflowUser!;
        if (!['مالك', 'مدير'].includes(caller.role)) {
          return res.status(403).json({
            ok: false,
            error: 'صلاحية الترحيل التجريبي مقصورة على المالك أو المدير فقط.',
          });
        }

        const body = (req.body || {}) as {
          centerId?: string;
          collections?: EntityCollectionsMap;
        };

        const requestedCenterId = (body.centerId || caller.center_id).trim();
        if (requestedCenterId !== caller.center_id) {
          return res.status(403).json({
            ok: false,
            error: 'لا يمكن تنفيذ ترحيل تجريبي لسنتر آخر غير السنتر التابع لحسابك.',
          });
        }

        if (!body.collections || !Array.isArray(body.collections.students)) {
          return res.status(400).json({
            ok: false,
            error: 'بيانات المجموعات المحلية المطلوبة للترحيل التجريبي غير مكتملة.',
          });
        }

        const crossTenantStudent = body.collections.students.find(
          (st) => st.centerId && st.centerId !== caller.center_id
        );
        if (crossTenantStudent) {
          return res.status(422).json({
            ok: false,
            error: `تم اكتشاف سجل طالب يتبع سنتراً آخر (${crossTenantStudent.centerId}) وتم إيقاف الترحيل لحماية العزل.`,
          });
        }

        const pilot = buildPilotMigrationPayload(body.collections, caller.center_id);
        const client = createUserScopedSupabaseClient(req.supabaseToken!);

        // 1) Update Center metadata if caller is Owner
        if (pilot.center && caller.role === 'مالك') {
          const { error: centerErr } = await client
            .from('centers')
            .upsert([pilot.center], { onConflict: 'id' });
          if (centerErr) {
            return res.status(403).json({
              ok: false,
              error: 'تعذر تحديث سجل السنتر على Supabase.',
            });
          }
        }

        // 2) Ensure default branch and upsert non-conflicting center branches
        const { data: existingBranches } = await client
          .from('branches')
          .select('id, is_default')
          .eq('center_id', caller.center_id);

        const existingDefault = (existingBranches || []).find((b) => b.is_default);
        const canonicalDefaultId = existingDefault?.id || pilot.defaultBranchId;

        const branchesToUpsert = pilot.branches.map((b) => {
          if (b.is_default && existingDefault && b.id !== existingDefault.id) {
            return { ...b, is_default: false };
          }
          return b;
        });

        if (branchesToUpsert.length > 0) {
          const { error: branchErr } = await client
            .from('branches')
            .upsert(branchesToUpsert, { onConflict: 'id' });
          if (branchErr) {
            return res.status(400).json({
              ok: false,
              error: 'تعذر مزامنة الفرع الرئيسي والفروع على Supabase.',
            });
          }
        }

        // 3) Idempotently align students against remote (center_id, code) so re-running never duplicates
        const { data: existingRemoteStudents } = await client
          .from('students')
          .select('id, code')
          .eq('center_id', caller.center_id);

        const normalizedPilotStudents = pilot.students.map((st) => ({
          ...st,
          branch_id:
            branchesToUpsert.some((b) => b.id === st.branch_id) ||
            (existingBranches || []).some((b) => b.id === st.branch_id)
              ? st.branch_id
              : canonicalDefaultId,
        }));

        const alignedStudents = alignPilotStudentsWithExistingRemote(
          normalizedPilotStudents,
          (existingRemoteStudents || []) as Array<{ id: string; code: string }>
        );

        if (alignedStudents.length > 0) {
          const { error: stErr } = await client
            .from('students')
            .upsert(alignedStudents, { onConflict: 'id' });
          if (stErr) {
            return res.status(400).json({
              ok: false,
              error: 'تعذر ترحيل سجلات الطلاب إلى Supabase.',
            });
          }
        }

        // 4) Verify authoritative remote counts & fetch synced slice
        const [{ data: remoteCenters }, { data: remoteBranches }, { data: remoteStudents }] =
          await Promise.all([
            client.from('centers').select('*').eq('id', caller.center_id),
            client
              .from('branches')
              .select('*')
              .eq('center_id', caller.center_id)
              .order('is_default', { ascending: false }),
            client
              .from('students')
              .select('*')
              .eq('center_id', caller.center_id)
              .order('created_at', { ascending: false }),
          ]);

        const expectedCounts = {
          centers: 1,
          branches: Math.max(1, branchesToUpsert.length),
          students: alignedStudents.length,
        };
        const remoteCounts = {
          centers: (remoteCenters || []).length,
          branches: (remoteBranches || []).length,
          students: (remoteStudents || []).length,
        };
        const countCheck = verifyMigratedCounts(expectedCounts, remoteCounts);

        return res.json({
          ok: countCheck.verified,
          verified: countCheck.verified,
          centerId: caller.center_id,
          defaultBranchId: canonicalDefaultId,
          expectedCounts,
          remoteCounts,
          mismatches: countCheck.mismatches,
          center: remoteCenters?.[0] || null,
          branches: remoteBranches || [],
          students: remoteStudents || [],
        });
      } catch {
        return res.status(500).json({
          ok: false,
          error: 'حدث خطأ أثناء تنفيذ الترحيل التجريبي (Pilot Migration).',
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

        if (rows.center && caller.role === 'مالك') {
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
