import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import type { DbClient, DbExecutor, RunResult, SqlParam } from './client.ts';

const { Pool, types } = pg;

let pgParsersRegistered = false;
function registerPgTypeParsers(): void {
  if (pgParsersRegistered) return;
  pgParsersRegistered = true;

  // INT8 (OID 20, e.g. COUNT(*)) -> JS number
  types.setTypeParser(20, (val: string) => Number(val));
  // NUMERIC (OID 1700) -> JS number
  types.setTypeParser(1700, (val: string) => parseFloat(val));
  // TIMESTAMPTZ (OID 1184) -> ISO-8601 UTC string
  types.setTypeParser(1184, (val: string) => new Date(val).toISOString());
  // TIMESTAMP (OID 1114) -> ISO-8601 UTC string
  types.setTypeParser(1114, (val: string) => new Date(`${val}Z`).toISOString());
  // JSON (OID 114) & JSONB (OID 3802) -> raw JSON string (matching SQLite TEXT storage)
  types.setTypeParser(114, (val: string) => val);
  types.setTypeParser(3802, (val: string) => val);
}

export function convertPlaceholdersToPg(sql: string): string {
  let index = 0;
  let out = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDoubleQuote) {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
    } else if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      out += ch;
    } else if (ch === '?' && !inSingleQuote && !inDoubleQuote) {
      index += 1;
      out += `$${index}`;
    } else {
      out += ch;
    }
  }

  return out;
}

class PgExecutor implements DbExecutor {
  readonly dialect = 'postgres' as const;
  private readonly queryable: pg.Pool | pg.PoolClient;

  constructor(queryable: pg.Pool | pg.PoolClient) {
    this.queryable = queryable;
  }

  bool(value: boolean): boolean {
    return Boolean(value);
  }

  async get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined> {
    const pgSql = convertPlaceholdersToPg(sql);
    const res = await this.queryable.query(pgSql, params);
    return res.rows[0] as T | undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> {
    const pgSql = convertPlaceholdersToPg(sql);
    const res = await this.queryable.query(pgSql, params);
    return res.rows as T[];
  }

  async run(sql: string, ...params: SqlParam[]): Promise<RunResult> {
    const pgSql = convertPlaceholdersToPg(sql);
    const res = await this.queryable.query(pgSql, params);
    return { changes: Number(res.rowCount ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    await this.queryable.query(sql);
  }
}

class PostgresDbClient extends PgExecutor implements DbClient {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    super(pool);
    this.pool = pool;
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txExecutor = new PgExecutor(client);
      try {
        const result = await fn(txExecutor);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error after failure
        }
        throw err;
      }
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

async function applySupabaseMigrations(db: PostgresDbClient): Promise<void> {
  await db.exec(`
    create table if not exists public.schema_migrations (
      version integer primary key,
      name text not null,
      applied_at timestamptz not null default now()
    );
  `);

  const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    return;
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => /^\d+_.*\.sql$/i.test(file))
    .sort();

  for (const file of files) {
    const version = Number(file.split('_')[0]);
    if (!Number.isInteger(version)) continue;

    const alreadyApplied = await db.get<{ version: number }>(
      `SELECT version FROM public.schema_migrations WHERE version = ?`,
      version
    );
    if (alreadyApplied) {
      continue;
    }

    // Handle pre-applied manual SQL Editor migrations safely
    if (version === 1) {
      const hasProfiles = await db.get<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name = 'profiles'
         ) AS exists`
      );
      if (hasProfiles?.exists) {
        await db.run(
          `INSERT INTO public.schema_migrations (version, name, applied_at) VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`,
          1,
          file.replace(/\.sql$/i, ''),
          new Date().toISOString()
        );
        continue;
      }
    }

    if (version === 2) {
      const hasShowExplanations = await db.get<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'exams' AND column_name = 'show_explanations'
         ) AS exists`
      );
      const hasDescGrades = await db.get<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name = 'descriptive_grades'
         ) AS exists`
      );
      if (hasShowExplanations?.exists && hasDescGrades?.exists) {
        await db.run(
          `INSERT INTO public.schema_migrations (version, name, applied_at) VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`,
          2,
          file.replace(/\.sql$/i, ''),
          new Date().toISOString()
        );
        continue;
      }
    }

    const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sqlText);
      await tx.run(
        `INSERT INTO public.schema_migrations (version, name, applied_at) VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`,
        version,
        file.replace(/\.sql$/i, ''),
        new Date().toISOString()
      );
    });
  }
}

export async function createPostgresDatabase(connectionString: string): Promise<DbClient> {
  registerPgTypeParsers();

  const isLocal =
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1') ||
    connectionString.includes('sslmode=disable');

  const pool = new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });

  const client = new PostgresDbClient(pool);
  await client.get('SELECT 1 AS ok');
  await applySupabaseMigrations(client);
  return client;
}
