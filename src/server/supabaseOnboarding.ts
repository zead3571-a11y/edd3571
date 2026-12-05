import express, { Request, Response } from 'express';
import { createClient } from '@supabase/supabase-js';
import {
  createUserScopedSupabaseClient,
  extractBearerToken,
  getServerSupabaseConfig,
  isServerSupabaseConfigured,
} from './supabaseClient.ts';
import { defaultBranchIdForCenter } from '../features/cloud/migrationVerifier.ts';

function getPrivilegedProvisioningClient() {
  const baseConfig = getServerSupabaseConfig();
  const secretKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  if (!baseConfig || !secretKey) {
    return null;
  }
  return createClient(baseConfig.url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

function isValidCenterId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

/**
 * Isolated onboarding endpoint that links a newly authenticated Supabase Auth user
 * to their own brand-new Center (and auto-created default branch) in PostgreSQL.
 *
 * Security invariants:
 * - Always verifies caller JWT first via auth.getUser(token).
 * - Never allows an already-linked user to switch or claim another center.
 * - Rejects claiming an existing center_id that already belongs to another account (409).
 * - Never exposes credentials or bypasses tenant isolation.
 */
export function createCloudOnboardingRouter() {
  const router = express.Router();

  router.post('/claim-center', async (req: Request, res: Response) => {
    if (!isServerSupabaseConfigured()) {
      return res.status(503).json({
        ok: false,
        error: 'ربط Supabase غير مُفعّل في إعدادات الخادم.',
      });
    }

    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        ok: false,
        error: 'مطلوب رمز مصادقة صالح (Authorization: Bearer <token>).',
      });
    }

    const adminClient = getPrivilegedProvisioningClient();
    if (!adminClient) {
      return res.status(503).json({
        ok: false,
        error: 'إعداد تهيئة الحساب الأولي غير مكتمل على الخادم.',
      });
    }

    try {
      const userClient = createUserScopedSupabaseClient(token);
      const { data: authData, error: authErr } = await userClient.auth.getUser(token);
      if (authErr || !authData.user) {
        return res.status(401).json({
          ok: false,
          error: 'جلسة المصادقة السحابية غير صالحة أو منتهية.',
        });
      }

      const authUser = authData.user;
      const { data: existingProfiles, error: profileCheckErr } = await adminClient
        .from('users')
        .select('id, center_id, branch_id, role, name, email, status')
        .eq('auth_uid', authUser.id)
        .limit(1);

      if (profileCheckErr) {
        return res.status(500).json({
          ok: false,
          error: 'تعذر التحقق من ملف المستخدم السحابي.',
        });
      }

      if (existingProfiles && existingProfiles.length > 0) {
        const existingUser = existingProfiles[0];
        const [{ data: centerRows }, { data: branchRows }] = await Promise.all([
          adminClient.from('centers').select('*').eq('id', existingUser.center_id).limit(1),
          adminClient
            .from('branches')
            .select('*')
            .eq('center_id', existingUser.center_id)
            .order('is_default', { ascending: false }),
        ]);

        const defaultBranch =
          (branchRows || []).find((b) => b.is_default) || (branchRows || [])[0] || null;

        return res.json({
          ok: true,
          alreadyProvisioned: true,
          center: centerRows?.[0] || null,
          branch: defaultBranch,
          branches: branchRows || [],
          user: existingUser,
        });
      }

      const body = (req.body || {}) as {
        centerId?: string;
        centerName?: string;
        governorate?: string;
        city?: string;
        address?: string;
        phone?: string;
        stages?: string[];
        ownerName?: string;
      };

      const requestedCenterId = (body.centerId || '').trim();
      const centerId = isValidCenterId(requestedCenterId)
        ? requestedCenterId
        : `center-${authUser.id.slice(0, 8)}`;

      const { data: existingCenter } = await adminClient
        .from('centers')
        .select('id')
        .eq('id', centerId)
        .limit(1);

      if (existingCenter && existingCenter.length > 0) {
        return res.status(409).json({
          ok: false,
          error: 'معرّف هذا السنتر مرتبط بحساب آخر بالفعل. استخدم حساب مالك السنتر أو أنشئ سنتراً جديداً.',
        });
      }

      const centerName = (body.centerName || 'سنتر EDUFLOW').trim();
      if (centerName.length < 2) {
        return res.status(400).json({
          ok: false,
          error: 'يرجى إدخال اسم صالح للسنتر.',
        });
      }

      const governorate = (body.governorate || 'القاهرة').trim();
      const city = (body.city || 'مدينة نصر').trim();
      const address = (body.address || '').trim();
      const phone = (body.phone || '').trim();
      const stages =
        Array.isArray(body.stages) && body.stages.length > 0
          ? body.stages
          : ['الصف الأول الثانوي', 'الصف الثاني الثانوي', 'الصف الثالث الثانوي'];
      const ownerName = (
        body.ownerName ||
        (authUser.user_metadata?.name as string | undefined) ||
        authUser.email?.split('@')[0] ||
        'مالك السنتر'
      ).trim();

      const { data: insertedCenter, error: centerErr } = await adminClient
        .from('centers')
        .insert({
          id: centerId,
          name: centerName,
          governorate,
          city,
          address,
          phone,
          stages,
          current_plan_id: 'pro',
          status: 'active',
        })
        .select('*')
        .single();

      if (centerErr || !insertedCenter) {
        return res.status(500).json({
          ok: false,
          error: 'تعذر إنشاء سجل السنتر على قاعدة البيانات السحابية.',
        });
      }

      const { data: branchRows } = await adminClient
        .from('branches')
        .select('*')
        .eq('center_id', centerId)
        .order('is_default', { ascending: false });

      const defaultBranch =
        (branchRows || []).find((b) => b.is_default) ||
        (branchRows || [])[0] || {
          id: defaultBranchIdForCenter(centerId),
          center_id: centerId,
          name: 'الفرع الرئيسي',
          is_default: true,
          status: 'active',
        };

      const userRowId = `u-${authUser.id}`;
      const { data: insertedUser, error: userErr } = await adminClient
        .from('users')
        .insert({
          id: userRowId,
          auth_uid: authUser.id,
          center_id: centerId,
          branch_id: defaultBranch.id,
          name: ownerName,
          email: (authUser.email || `${authUser.id}@eduflow.local`).toLowerCase(),
          phone,
          role: 'مالك',
          status: 'active',
        })
        .select('id, center_id, branch_id, role, name, email, status')
        .single();

      if (userErr || !insertedUser) {
        await adminClient.from('centers').delete().eq('id', centerId);
        return res.status(500).json({
          ok: false,
          error: 'تعذر ربط حساب المالك بالسنتر المنشأ.',
        });
      }

      return res.status(201).json({
        ok: true,
        alreadyProvisioned: false,
        center: insertedCenter,
        branch: defaultBranch,
        branches: branchRows || [defaultBranch],
        user: insertedUser,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        error: 'حدث خطأ غير متوقع أثناء تهيئة الحساب السحابي.',
      });
    }
  });

  return router;
}
