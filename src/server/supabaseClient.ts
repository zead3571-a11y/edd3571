import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

export function getServerSupabaseConfig(): SupabaseEnvConfig | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey || !/^https?:\/\//i.test(url)) {
    return null;
  }
  return { url, anonKey };
}

export function isServerSupabaseConfigured(): boolean {
  return getServerSupabaseConfig() !== null;
}

export function extractBearerToken(req: Pick<Request, 'headers'>): string | null {
  const raw = req.headers.authorization;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

/**
 * Instantiates a per-request Supabase client bound strictly to the caller's JWT.
 * Never uses service_role privileges so PostgreSQL Row-Level Security (RLS)
 * is enforced on every read and mutation.
 */
export function createUserScopedSupabaseClient(
  accessToken: string,
  configOverride?: SupabaseEnvConfig
): SupabaseClient {
  const config = configOverride || getServerSupabaseConfig();
  if (!config) {
    throw new Error('Supabase runtime configuration missing.');
  }
  return createClient(config.url, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}
