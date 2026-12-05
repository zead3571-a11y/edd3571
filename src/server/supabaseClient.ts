import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
  jwksUrl: string;
}

export function getServerSupabaseConfig(): SupabaseEnvConfig | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !anonKey || !/^https?:\/\//i.test(url)) {
    return null;
  }
  const normalizedBase = url.replace(/\/+$/, '');
  const jwksUrl = (
    process.env.SUPABASE_JWKS_URL ||
    `${normalizedBase}/auth/v1/.well-known/jwks.json`
  ).trim();
  return { url: normalizedBase, anonKey, jwksUrl };
}

export function isServerSupabaseConfigured(): boolean {
  return getServerSupabaseConfig() !== null;
}

export function getServerJwksUrl(): string | null {
  return getServerSupabaseConfig()?.jwksUrl || null;
}

export function extractBearerToken(req: Pick<Request, 'headers'>): string | null {
  const raw = req.headers.authorization;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

/**
 * Instantiates a per-request Supabase client bound strictly to the caller's JWT
 * using the public publishable/anon key. Never uses secret/service_role privileges
 * so PostgreSQL Row-Level Security (RLS) is enforced on every read and mutation.
 */
export function createUserScopedSupabaseClient(
  accessToken?: string,
  configOverride?: Partial<SupabaseEnvConfig> & { url: string; anonKey: string }
): SupabaseClient {
  const config = configOverride || getServerSupabaseConfig();
  if (!config) {
    throw new Error('Supabase runtime configuration missing.');
  }
  const headers: Record<string, string> = {};
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return createClient(config.url, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers,
    },
  });
}
