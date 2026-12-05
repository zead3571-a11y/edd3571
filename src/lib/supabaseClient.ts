import { createClient, RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

let cachedBrowserClient: SupabaseClient | null = null;

function readBrowserEnv(): { url: string; anonKey: string } {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
  const url = (metaEnv.VITE_SUPABASE_URL || '').trim();
  const anonKey = (metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY || metaEnv.VITE_SUPABASE_ANON_KEY || '').trim();
  return { url, anonKey };
}

export function isSupabaseBrowserConfigured(): boolean {
  const { url, anonKey } = readBrowserEnv();
  return Boolean(url && anonKey && /^https?:\/\//i.test(url));
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!isSupabaseBrowserConfigured()) {
    return null;
  }
  if (!cachedBrowserClient) {
    const { url, anonKey } = readBrowserEnv();
    cachedBrowserClient = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedBrowserClient;
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  const client = getSupabaseBrowserClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token || null;
}

export async function signInSupabaseEmailPassword(
  email: string,
  password: string
): Promise<{ ok: boolean; accessToken?: string; error?: string }> {
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      error: 'إعدادات Supabase العامة غير مضبوطة في متغيرات البيئة (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).',
    };
  }
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error || !data.session) {
    return {
      ok: false,
      error: error?.message || 'تعذر تسجيل الدخول السحابي عبر Supabase Auth.',
    };
  }
  return {
    ok: true,
    accessToken: data.session.access_token,
  };
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseBrowserClient();
  if (!client) return;
  await client.auth.signOut();
}

export function subscribeToCenterRealtime(
  centerId: string,
  onTableChange: (table: string) => void
): () => void {
  const client = getSupabaseBrowserClient();
  if (!client || !centerId) {
    return () => {};
  }

  const tables = ['students', 'groups', 'sessions', 'attendance_records', 'invoices', 'payments'];
  let channel: RealtimeChannel = client.channel(`eduflow:center:${centerId}`);
  for (const table of tables) {
    channel = channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table,
        filter: `center_id=eq.${centerId}`,
      },
      () => onTableChange(table)
    );
  }
  channel.subscribe();

  return () => {
    client.removeChannel(channel).catch(() => {});
  };
}
