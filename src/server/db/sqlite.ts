import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { DbClient, DbExecutor, RunResult, SqlParam } from './client.ts';

export type SqliteDb = DbClient;

const INITIAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  student_number TEXT NOT NULL UNIQUE,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
  profile_photo_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teachers (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  employee_number TEXT UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  question_bank_id TEXT NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  question_type TEXT NOT NULL CHECK (question_type IN ('mcq_single', 'mcq_multi', 'short_text', 'long_text')),
  topic TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  code_block TEXT,
  media_url TEXT,
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  marks REAL NOT NULL CHECK (marks > 0),
  negative_marks REAL NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  shuffle_options INTEGER NOT NULL DEFAULT 1 CHECK (shuffle_options IN (0, 1)),
  content_json TEXT NOT NULL DEFAULT '{}',
  correct_answer_json TEXT NOT NULL DEFAULT '{}',
  explanation TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_options (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  option_text TEXT NOT NULL,
  option_order INTEGER NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  question_bank_id TEXT NOT NULL REFERENCES question_banks(id) ON DELETE RESTRICT,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
  available_from TEXT NOT NULL,
  available_until TEXT NOT NULL,
  total_marks REAL NOT NULL CHECK (total_marks > 0),
  passing_marks REAL NOT NULL CHECK (passing_marks >= 0),
  questions_to_select INTEGER NOT NULL CHECK (questions_to_select > 0),
  randomize_questions INTEGER NOT NULL DEFAULT 1 CHECK (randomize_questions IN (0, 1)),
  randomize_options INTEGER NOT NULL DEFAULT 1 CHECK (randomize_options IN (0, 1)),
  allow_previous_navigation INTEGER NOT NULL DEFAULT 1 CHECK (allow_previous_navigation IN (0, 1)),
  allow_manual_qr_fallback INTEGER NOT NULL DEFAULT 0 CHECK (allow_manual_qr_fallback IN (0, 1)),
  result_release_at TEXT,
  results_released INTEGER NOT NULL DEFAULT 0 CHECK (results_released IN (0, 1)),
  show_explanations INTEGER NOT NULL DEFAULT 0 CHECK (show_explanations IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'active', 'completed', 'archived')),
  violation_policy_json TEXT NOT NULL DEFAULT '{"warningThreshold":1,"suspendThreshold":2,"requireFullscreen":true}',
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teacher_exam_assignments (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  can_suspend INTEGER NOT NULL DEFAULT 1 CHECK (can_suspend IN (0, 1)),
  can_resume INTEGER NOT NULL DEFAULT 1 CHECK (can_resume IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (teacher_id, exam_id)
);

CREATE TABLE IF NOT EXISTS exam_batch_assignments (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (exam_id, batch_id)
);

CREATE TABLE IF NOT EXISTS exam_student_assignments (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (exam_id, student_id)
);

CREATE TABLE IF NOT EXISTS exam_sessions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN (
    'PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED',
    'RESUME_PENDING', 'TERMINATED', 'SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED', 'CANCELLED'
  )),
  authorized_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  authorized_at TEXT,
  started_at TEXT,
  ends_at TEXT,
  submitted_at TEXT,
  last_heartbeat_at TEXT,
  suspension_reason TEXT,
  suspended_at TEXT,
  terminated_at TEXT,
  termination_reason TEXT,
  resumed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_sessions_single_active
  ON exam_sessions (exam_id, student_id)
  WHERE status IN ('PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED', 'RESUME_PENDING');

CREATE TABLE IF NOT EXISTS qr_tokens (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('INITIAL_AUTH', 'RE_ENTRY')),
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  redeemed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  invalidated_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempt_questions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  display_order INTEGER NOT NULL,
  option_order_json TEXT NOT NULL DEFAULT '[]',
  marks REAL NOT NULL,
  UNIQUE (session_id, question_id)
);

CREATE TABLE IF NOT EXISTS answers (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  answer_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  saved_at TEXT NOT NULL,
  UNIQUE (session_id, question_id)
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR',
    'CONNECTION_INTERRUPTION', 'HEARTBEAT_MISSED',
    'UNUSUAL_SESSION_RECONNECT', 'MANUAL_TEACHER_FLAG'
  )),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  server_recorded_at TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'acknowledged', 'approved_resume', 'rejected')),
  reviewed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT
);

CREATE TABLE IF NOT EXISTS exam_results (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES exam_sessions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  objective_marks REAL NOT NULL DEFAULT 0,
  descriptive_marks REAL,
  total_marks REAL NOT NULL DEFAULT 0,
  result_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (result_status IN ('pending_review', 'graded', 'passed', 'failed')),
  graded_at TEXT,
  released_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS descriptive_grades (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  awarded_marks REAL NOT NULL CHECK (awarded_marks >= 0),
  feedback TEXT NOT NULL DEFAULT '',
  graded_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  graded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (session_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_profile ON auth_sessions(profile_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_students_batch ON students(batch_id);
CREATE INDEX IF NOT EXISTS idx_questions_bank_status ON questions(question_bank_id, status);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam_status ON exam_sessions(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_incidents_session ON incidents(session_id, server_recorded_at);
CREATE INDEX IF NOT EXISTS idx_descriptive_grades_session ON descriptive_grades(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
`;

function bindSqliteParams(params: SqlParam[]): SQLInputValue[] {
  return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

class SqliteDbClient implements DbClient {
  readonly dialect = 'sqlite' as const;
  private readonly rawDb: DatabaseSync;
  private txTail: Promise<void> = Promise.resolve();

  constructor(rawDb: DatabaseSync) {
    this.rawDb = rawDb;
  }

  bool(value: boolean): 0 | 1 {
    return value ? 1 : 0;
  }

  async get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined> {
    return this.rawDb.prepare(sql).get(...bindSqliteParams(params)) as T | undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> {
    return this.rawDb.prepare(sql).all(...bindSqliteParams(params)) as T[];
  }

  async run(sql: string, ...params: SqlParam[]): Promise<RunResult> {
    const res = this.rawDb.prepare(sql).run(...bindSqliteParams(params));
    return { changes: Number(res.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.rawDb.exec(sql);
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.txTail;
    this.txTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      this.rawDb.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this);
        this.rawDb.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.rawDb.exec('ROLLBACK');
        } catch {
          // ignore rollback errors after failure
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    this.rawDb.close();
  }
}

function ensureExamSessionsAcceptsTerminated(db: DatabaseSync): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'exam_sessions'`)
    .get() as { sql?: string } | undefined;

  if (!row?.sql || row.sql.includes(`'TERMINATED'`)) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  let inTransaction = false;
  try {
    db.exec('BEGIN IMMEDIATE;');
    inTransaction = true;
    db.exec(`
      CREATE TABLE exam_sessions_migrated (
        id TEXT PRIMARY KEY,
        exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
        student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN (
          'PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED',
          'RESUME_PENDING', 'TERMINATED', 'SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED', 'CANCELLED'
        )),
        authorized_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        authorized_at TEXT,
        started_at TEXT,
        ends_at TEXT,
        submitted_at TEXT,
        last_heartbeat_at TEXT,
        suspension_reason TEXT,
        suspended_at TEXT,
        terminated_at TEXT,
        termination_reason TEXT,
        resumed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    db.exec(`
      INSERT INTO exam_sessions_migrated (
        id, exam_id, student_id, status, authorized_by, authorized_at,
        started_at, ends_at, submitted_at, last_heartbeat_at,
        suspension_reason, suspended_at, terminated_at, termination_reason,
        resumed_at, created_at, updated_at
      )
      SELECT
        id, exam_id, student_id, status, authorized_by, authorized_at,
        started_at, ends_at, submitted_at, last_heartbeat_at,
        suspension_reason, suspended_at, terminated_at, termination_reason,
        resumed_at, created_at, updated_at
      FROM exam_sessions;
    `);
    db.exec('DROP TABLE exam_sessions;');
    db.exec('ALTER TABLE exam_sessions_migrated RENAME TO exam_sessions;');
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_sessions_single_active
        ON exam_sessions (exam_id, student_id)
        WHERE status IN ('PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED', 'RESUME_PENDING');
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam_status
        ON exam_sessions (exam_id, status);
    `);
    db.exec('COMMIT;');
    inTransaction = false;
  } catch (err) {
    if (inTransaction) db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function createSqliteDatabase(dbPath: string): DbClient {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(INITIAL_SCHEMA_SQL);

  // Idempotent column check for existing SQLite databases created before Phase 9
  const examColumns = db.prepare(`PRAGMA table_info(exams)`).all() as Array<{ name: string }>;
  if (!examColumns.some((col) => col.name === 'show_explanations')) {
    db.exec(
      `ALTER TABLE exams ADD COLUMN show_explanations INTEGER NOT NULL DEFAULT 0 CHECK (show_explanations IN (0, 1))`
    );
  }

  // Idempotent termination columns for existing SQLite databases created before
  // the lockdown-hardening phase.
  const sessionColumns = db.prepare(`PRAGMA table_info(exam_sessions)`).all() as Array<{ name: string }>;
  if (!sessionColumns.some((col) => col.name === 'terminated_at')) {
    db.exec(`ALTER TABLE exam_sessions ADD COLUMN terminated_at TEXT`);
  }
  if (!sessionColumns.some((col) => col.name === 'termination_reason')) {
    db.exec(`ALTER TABLE exam_sessions ADD COLUMN termination_reason TEXT`);
  }

  // SQLite cannot alter a CHECK constraint in place, so existing file-backed
  // databases need the session table rebuilt to accept the new TERMINATED status.
  ensureExamSessionsAcceptsTerminated(db);

  const existingV1 = db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get();
  if (!existingV1) {
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      1,
      '0001_initial_schema',
      new Date().toISOString()
    );
  }
  const existingV2 = db.prepare('SELECT version FROM schema_migrations WHERE version = 2').get();
  if (!existingV2) {
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      2,
      '0002_grading_release_and_explanations',
      new Date().toISOString()
    );
  }
  const existingV3 = db.prepare('SELECT version FROM schema_migrations WHERE version = 3').get();
  if (!existingV3) {
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      3,
      '0003_auth_sessions_and_password_hash',
      new Date().toISOString()
    );
  }
  const existingV4 = db.prepare('SELECT version FROM schema_migrations WHERE version = 4').get();
  if (!existingV4) {
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      4,
      '0004_session_termination_lockdown',
      new Date().toISOString()
    );
  }

  return new SqliteDbClient(db);
}
