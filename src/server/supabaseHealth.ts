import {
  createUserScopedSupabaseClient,
  getServerJwksUrl,
  getServerSupabaseConfig,
} from './supabaseClient.ts';

export interface SupabaseConnectionHealth {
  ok: boolean;
  configured: boolean;
  frontendEnvReady: boolean;
  backendEnvReady: boolean;
  jwksConfigured: boolean;
  authReachable: boolean;
  dbReachable: boolean;
  schemaReady: boolean;
  mode: 'supabase_rls' | 'local_storage_fallback';
  latencyMs: number;
  checkedAt: string;
  note: string;
}

/**
 * Checks connectivity to Supabase Auth (JWKS) and PostgREST/PostgreSQL using
 * strictly the public publishable/anon key. Never exposes secret keys, raw env
 * values, or internal stack traces.
 */
export async function checkSupabaseConnectionHealth(): Promise<SupabaseConnectionHealth> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  const frontendEnvReady = Boolean(
    (process.env.VITE_SUPABASE_URL || '').trim() &&
      (process.env.VITE_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim()
  );
  const backendEnvReady = Boolean(
    (process.env.SUPABASE_URL || '').trim() &&
      (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '').trim()
  );

  const config = getServerSupabaseConfig();
  const jwksUrl = getServerJwksUrl();
  if (!config) {
    return {
      ok: false,
      configured: false,
      frontendEnvReady,
      backendEnvReady,
      jwksConfigured: Boolean(jwksUrl),
      authReachable: false,
      dbReachable: false,
      schemaReady: false,
      mode: 'local_storage_fallback',
      latencyMs: Date.now() - startedAt,
      checkedAt,
      note: 'متغيرات Supabase غير مضبوطة بالكامل في بيئة الخادم.',
    };
  }

  let authReachable = false;
  let dbReachable = false;
  let schemaReady = false;

  try {
    if (jwksUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        const jwksRes = await fetch(jwksUrl, { signal: controller.signal });
        if (jwksRes.ok) {
          const payload = (await jwksRes.json().catch(() => null)) as { keys?: unknown[] } | null;
          authReachable = Boolean(payload && Array.isArray(payload.keys));
        }
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    authReachable = false;
  }

  try {
    const publicClient = createUserScopedSupabaseClient();
    const { error, status } = await publicClient.from('centers').select('id').limit(1);
    if (!error) {
      dbReachable = true;
      schemaReady = true;
    } else if (error.code === 'PGRST205' || status === 404) {
      // PostgREST responded cleanly from Supabase DB, but Foundation SQL migrations are not yet applied.
      dbReachable = true;
      schemaReady = false;
    } else if (error.code === '42501' || status === 401 || status === 403) {
      // Table exists and RLS actively blocked anonymous query.
      dbReachable = true;
      schemaReady = true;
    } else {
      dbReachable = status > 0 && status < 500;
      schemaReady = false;
    }
  } catch {
    dbReachable = false;
    schemaReady = false;
  }

  const mode: SupabaseConnectionHealth['mode'] =
    authReachable && dbReachable && schemaReady ? 'supabase_rls' : 'local_storage_fallback';

  let note = 'الاتصال بـ Supabase نشط وجاهز مع تفعيل RLS.';
  if (!authReachable || !dbReachable) {
    note = 'تعذر الوصول إلى خادم Supabase عبر الشبكة في هذه اللحظة.';
  } else if (!schemaReady) {
    note =
      'تم الاتصال بمشروع Supabase بنجاح، ولكن جداول قاعدة البيانات غير منشأة بعد؛ يلزم تطبيق ملفات supabase/migrations/.';
  }

  return {
    ok: authReachable && dbReachable,
    configured: true,
    frontendEnvReady,
    backendEnvReady,
    jwksConfigured: Boolean(jwksUrl),
    authReachable,
    dbReachable,
    schemaReady,
    mode,
    latencyMs: Date.now() - startedAt,
    checkedAt,
    note,
  };
}
