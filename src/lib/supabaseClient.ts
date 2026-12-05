import { createClient, RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseStudentRow } from '../features/cloud/studentsCloudService';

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

export async function getSupabaseSessionSummary(): Promise<{
  accessToken: string;
  email: string;
  userId: string;
} | null> {
  const client = getSupabaseBrowserClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  if (!data.session) return null;
  return {
    accessToken: data.session.access_token,
    email: data.session.user.email || '',
    userId: data.session.user.id,
  };
}

export async function signInSupabaseEmailPassword(
  email: string,
  password: string
): Promise<{ ok: boolean; accessToken?: string; email?: string; userId?: string; error?: string }> {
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
    email: data.session.user.email || email.trim().toLowerCase(),
    userId: data.session.user.id,
  };
}

export async function signUpSupabaseEmailPassword(
  email: string,
  password: string,
  displayName?: string
): Promise<{
  ok: boolean;
  accessToken?: string;
  email?: string;
  userId?: string;
  confirmationRequired?: boolean;
  error?: string;
}> {
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      error: 'إعدادات Supabase العامة غير مضبوطة في متغيرات البيئة.',
    };
  }
  const normalizedEmail = email.trim().toLowerCase();
  const { data, error } = await client.auth.signUp({
    email: normalizedEmail,
    password,
    options: displayName
      ? {
          data: { name: displayName.trim() },
        }
      : undefined,
  });

  if (error) {
    return {
      ok: false,
      error: error.message || 'تعذر إنشاء الحساب السحابي على Supabase.',
    };
  }

  if (!data.session) {
    return {
      ok: true,
      confirmationRequired: true,
      email: normalizedEmail,
      userId: data.user?.id,
    };
  }

  return {
    ok: true,
    accessToken: data.session.access_token,
    email: data.session.user.email || normalizedEmail,
    userId: data.session.user.id,
    confirmationRequired: false,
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

export interface RealtimeStudentChangePayload {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  newRow: SupabaseStudentRow | null;
  oldRow: { id?: string } | null;
}

/**
 * Subscribes to live PostgreSQL changes on public.students filtered strictly by center_id.
 * Syncs the current Supabase Auth JWT to the Realtime socket so RLS enforcement applies.
 */
export function subscribeToCenterStudentsRealtime(
  centerId: string,
  onEvent: (payload: RealtimeStudentChangePayload) => void,
  onStatus?: (status: string) => void
): () => void {
  const client = getSupabaseBrowserClient();
  if (!client || !centerId) {
    return () => {};
  }

  let disposed = false;
  let channel: RealtimeChannel | null = null;

  void (async () => {
    const { data } = await client.auth.getSession();
    if (disposed) return;
    if (data.session?.access_token) {
      await client.realtime.setAuth(data.session.access_token);
    }
    if (disposed) return;

    const channelName = `eduflow:students:${centerId}:${Date.now()}`;
    channel = client
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'students',
          filter: `center_id=eq.${centerId}`,
        },
        (payload) => {
          const eventType = (payload.eventType || '').toUpperCase() as
            | 'INSERT'
            | 'UPDATE'
            | 'DELETE';
          if (!['INSERT', 'UPDATE', 'DELETE'].includes(eventType)) return;
          onEvent({
            eventType,
            newRow: (payload.new || null) as SupabaseStudentRow | null,
            oldRow: (payload.old || null) as { id?: string } | null,
          });
        }
      )
      .subscribe((status) => {
        onStatus?.(status);
      });
  })();

  return () => {
    disposed = true;
    if (channel) {
      client.removeChannel(channel).catch(() => {});
      channel = null;
    }
  };
}
