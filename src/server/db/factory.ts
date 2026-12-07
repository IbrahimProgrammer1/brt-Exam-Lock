import { serverConfig } from '../config.ts';
import type { DbClient } from './client.ts';
import { createPostgresDatabase } from './postgres.ts';

export async function createConfiguredDatabase(): Promise<DbClient> {
  if (serverConfig.dbDriver === 'supabase') {
    if (!serverConfig.databaseUrl) {
      throw new Error(
        'DB_DRIVER="supabase" requires DATABASE_URL (your Supabase PostgreSQL connection string from Supabase Dashboard -> Connect -> URI) in .env.local.'
      );
    }
    return createPostgresDatabase(serverConfig.databaseUrl);
  }

  // Loaded lazily so serverless runtimes (e.g. Vercel with DB_DRIVER="supabase")
  // never evaluate the local-only node:sqlite module.
  const { createSqliteDatabase } = await import('./sqlite.ts');
  return createSqliteDatabase(serverConfig.sqlitePath);
}

export async function checkSupabaseRestReachable(): Promise<{
  configured: boolean;
  reachable: boolean;
  statusCode?: number;
}> {
  if (!serverConfig.supabaseConfigured) {
    return { configured: false, reachable: false };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(`${serverConfig.supabaseUrl.replace(/\/$/, '')}/auth/v1/settings`, {
        headers: {
          apikey: serverConfig.supabaseAnonKey,
        },
        signal: controller.signal,
      });
      return {
        configured: true,
        reachable: response.ok,
        statusCode: response.status,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { configured: true, reachable: false };
  }
}
