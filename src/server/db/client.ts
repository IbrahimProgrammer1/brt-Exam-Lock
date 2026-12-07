export type SqlParam = string | number | boolean | null | Uint8Array;

export interface RunResult {
  changes: number;
}

export type DbDialect = 'sqlite' | 'postgres';

export interface DbExecutor {
  readonly dialect: DbDialect;
  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  run(sql: string, ...params: SqlParam[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  bool(value: boolean): 0 | 1 | boolean;
}

export interface DbClient extends DbExecutor {
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't';
}

export function parseJsonCol<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') {
    return fallback;
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  if (typeof raw === 'object') {
    return raw as T;
  }
  return fallback;
}

export async function withTransaction<T>(
  db: DbClient,
  fn: (tx: DbExecutor) => Promise<T>
): Promise<T> {
  return db.transaction(fn);
}
