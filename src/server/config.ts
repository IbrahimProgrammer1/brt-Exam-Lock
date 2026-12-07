import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env.local first (for local developer overrides), then .env (existing process.env takes precedence).
// Skip .env.local during `node:test` runs so developer-local secrets/settings (for example
// ADMIN_BOOTSTRAP_PASSCODE) do not change the integration-test expectations.
const runningUnderNodeTest = Boolean(process.env.NODE_TEST_CONTEXT);
const envLocalPath = path.resolve(process.cwd(), '.env.local');
if (!runningUnderNodeTest && fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath });
}
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().default('http://localhost:3000'),
  DB_DRIVER: z.enum(['sqlite', 'supabase']).default('sqlite'),
  SQLITE_PATH: z.string().min(1).default('./data/examlock.sqlite'),
  SESSION_SECRET: z.string().optional().default(''),
  ADMIN_BOOTSTRAP_PASSCODE: z.string().optional().default(''),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_ANON_KEY: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  DATABASE_URL: z.string().optional().default(''),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid server environment configuration:', parsed.error.issues);
  process.exit(1);
}

const raw = parsed.data;
const ephemeralSecret = crypto.randomBytes(32).toString('hex');

export const serverConfig = {
  nodeEnv: raw.NODE_ENV,
  port: raw.PORT,
  appUrl: raw.APP_URL,
  dbDriver: raw.DB_DRIVER,
  sqlitePath: raw.SQLITE_PATH,
  sessionSecret: raw.SESSION_SECRET.trim().length >= 16 ? raw.SESSION_SECRET.trim() : ephemeralSecret,
  usingEphemeralSecret: raw.SESSION_SECRET.trim().length < 16,
  adminBootstrapPasscode: raw.ADMIN_BOOTSTRAP_PASSCODE.trim(),
  supabaseUrl: raw.SUPABASE_URL.trim(),
  supabaseAnonKey: raw.SUPABASE_ANON_KEY.trim(),
  supabaseServiceRoleKey: raw.SUPABASE_SERVICE_ROLE_KEY.trim(),
  databaseUrl: raw.DATABASE_URL.trim(),
  supabaseConfigured: Boolean(
    raw.SUPABASE_URL.trim() && raw.SUPABASE_ANON_KEY.trim() && raw.SUPABASE_SERVICE_ROLE_KEY.trim()
  ),
  sessionTtlSeconds: 12 * 60 * 60, // 12 hours
} as const;
