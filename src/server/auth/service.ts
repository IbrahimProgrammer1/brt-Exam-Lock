import crypto from 'node:crypto';
import type {
  AuthStatusResponse,
  AuthUser,
  LoginResponse,
  RoleOverviewResponse,
  UserRole,
} from '../../shared/types.ts';
import { serverConfig } from '../config.ts';
import { writeAuditLog } from '../db/audit.ts';
import { parseJsonCol, toBool, withTransaction, type DbClient, type DbExecutor } from '../db/client.ts';
import {
  hashPassword,
  safeCompareStrings,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './crypto.ts';

interface ProfileRow {
  id: string;
  role: UserRole;
  full_name: string;
  email: string;
  password_hash: string;
  is_active: number | boolean;
}

export class AuthError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function getAuthStatus(db: DbExecutor): Promise<AuthStatusResponse> {
  const row = await db.get<{ count: number }>(
    `SELECT COUNT(*) as count FROM profiles WHERE role = 'admin' AND is_active = TRUE`
  );
  return {
    initialized: Number(row?.count ?? 0) > 0,
    requiresBootstrapPasscode: serverConfig.adminBootstrapPasscode.length > 0,
    dbDriver: serverConfig.dbDriver,
  };
}

export interface BootstrapInput {
  fullName: string;
  email: string;
  password: string;
  bootstrapPasscode?: string;
  createSampleAccounts?: boolean;
  samplePassword?: string;
}

export async function bootstrapInitialAdmin(
  db: DbClient,
  input: BootstrapInput,
  secret: string
): Promise<LoginResponse> {
  if (serverConfig.adminBootstrapPasscode.length > 0) {
    const provided = (input.bootstrapPasscode ?? '').trim();
    if (!provided || !safeCompareStrings(provided, serverConfig.adminBootstrapPasscode)) {
      throw new AuthError(403, 'Invalid bootstrap passcode.');
    }
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  const samplePasswordHash =
    input.createSampleAccounts && input.samplePassword
      ? await hashPassword(input.samplePassword)
      : input.createSampleAccounts
        ? passwordHash
        : null;

  const now = new Date().toISOString();
  const adminId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + serverConfig.sessionTtlSeconds * 1000).toISOString();

  await withTransaction(db, async (tx) => {
    const existingAdmin = await tx.get<{ id: string }>(
      `SELECT id FROM profiles WHERE role = 'admin' LIMIT 1`
    );
    if (existingAdmin) {
      throw new AuthError(409, 'Initial administrator has already been claimed.');
    }

    const existingEmail = await tx.get<{ id: string }>(
      `SELECT id FROM profiles WHERE email = ?`,
      normalizedEmail
    );
    if (existingEmail) {
      throw new AuthError(409, 'An account with that email already exists.');
    }

    await tx.run(
      `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
       VALUES (?, 'admin', ?, ?, ?, TRUE, ?, ?)`,
      adminId,
      input.fullName.trim(),
      normalizedEmail,
      passwordHash,
      now,
      now
    );

    if (input.createSampleAccounts && samplePasswordHash) {
      const batchId = crypto.randomUUID();
      const classId = crypto.randomUUID();
      const subjectId = crypto.randomUUID();
      const teacherProfileId = crypto.randomUUID();
      const teacherId = crypto.randomUUID();
      const studentProfileId = crypto.randomUUID();
      const studentId = crypto.randomUUID();

      await tx.run(
        `INSERT INTO batches (id, name, description, is_active, created_at, updated_at)
         VALUES (?, 'Batch 2026-A', 'Initial pilot cohort', TRUE, ?, ?)`,
        batchId,
        now,
        now
      );

      await tx.run(
        `INSERT INTO classes (id, name, description, is_active, created_at, updated_at)
         VALUES (?, 'CS-101', 'Computer Science Foundation', TRUE, ?, ?)`,
        classId,
        now,
        now
      );

      await tx.run(
        `INSERT INTO subjects (id, name, code, description, created_at, updated_at)
         VALUES (?, 'Computer Science', 'CS101', 'Core algorithms and systems', ?, ?)`,
        subjectId,
        now,
        now
      );

      await tx.run(
        `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
         VALUES (?, 'teacher', 'Dr. Nadia Khan', 'teacher@examlock.local', ?, TRUE, ?, ?)`,
        teacherProfileId,
        samplePasswordHash,
        now,
        now
      );

      await tx.run(
        `INSERT INTO teachers (id, profile_id, employee_number, created_at)
         VALUES (?, ?, 'EMP-1001', ?)`,
        teacherId,
        teacherProfileId,
        now
      );

      await tx.run(
        `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
         VALUES (?, 'student', 'Amina Tariq', 'student@examlock.local', ?, TRUE, ?, ?)`,
        studentProfileId,
        samplePasswordHash,
        now,
        now
      );

      await tx.run(
        `INSERT INTO students (id, profile_id, student_number, batch_id, class_id, created_at)
         VALUES (?, ?, 'STU-2026-001', ?, ?, ?)`,
        studentId,
        studentProfileId,
        batchId,
        classId,
        now
      );
    }

    await tx.run(
      `INSERT INTO auth_sessions (id, profile_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)`,
      sessionId,
      adminId,
      expiresAt,
      now
    );

    await writeAuditLog(tx, {
      actorProfileId: adminId,
      action: 'SYSTEM_BOOTSTRAP_ADMIN',
      entityType: 'profile',
      entityId: adminId,
      metadata: {
        email: normalizedEmail,
        createdSampleAccounts: Boolean(input.createSampleAccounts),
      },
    });
  });

  const signed = signSessionToken(
    { sub: adminId, jti: sessionId, role: 'admin' },
    secret,
    serverConfig.sessionTtlSeconds
  );

  return {
    token: signed.token,
    expiresAt: signed.expiresAt,
    user: {
      id: adminId,
      email: normalizedEmail,
      fullName: input.fullName.trim(),
      role: 'admin',
      isActive: true,
    },
  };
}

// Precomputed dummy scrypt hash to equalize timing when email does not exist
const DUMMY_HASH =
  'scrypt$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

export async function loginWithPassword(
  db: DbExecutor,
  email: string,
  password: string,
  secret: string,
  meta?: { userAgent?: string; ipAddress?: string }
): Promise<LoginResponse> {
  const normalizedEmail = email.trim().toLowerCase();
  const profile = await db.get<ProfileRow>(
    `SELECT id, role, full_name, email, password_hash, is_active
     FROM profiles
     WHERE email = ?`,
    normalizedEmail
  );

  if (!profile) {
    await verifyPassword(password, DUMMY_HASH);
    throw new AuthError(401, 'Invalid email or password.');
  }

  const valid = await verifyPassword(password, profile.password_hash);
  if (!valid) {
    throw new AuthError(401, 'Invalid email or password.');
  }

  if (!toBool(profile.is_active)) {
    throw new AuthError(403, 'Account is deactivated. Contact your institution administrator.');
  }

  const sessionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const signed = signSessionToken(
    { sub: profile.id, jti: sessionId, role: profile.role },
    secret,
    serverConfig.sessionTtlSeconds
  );

  await db.run(
    `INSERT INTO auth_sessions (id, profile_id, expires_at, user_agent, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    sessionId,
    profile.id,
    signed.expiresAt,
    meta?.userAgent ?? null,
    meta?.ipAddress ?? null,
    now
  );

  await writeAuditLog(db, {
    actorProfileId: profile.id,
    action: 'AUTH_LOGIN',
    entityType: 'auth_session',
    entityId: sessionId,
    metadata: { role: profile.role },
  });

  const user = await loadAuthUserByProfileId(db, profile.id);
  if (!user) {
    throw new AuthError(401, 'Unable to load account profile.');
  }

  return {
    token: signed.token,
    expiresAt: signed.expiresAt,
    user,
  };
}

export async function loadAuthUserByProfileId(
  db: DbExecutor,
  profileId: string
): Promise<AuthUser | null> {
  const row = await db.get<{
    id: string;
    email: string;
    full_name: string;
    role: UserRole;
    is_active: number | boolean;
    student_id: string | null;
    student_number: string | null;
    batch_id: string | null;
    batch_name: string | null;
    teacher_id: string | null;
    employee_number: string | null;
  }>(
    `SELECT
       p.id,
       p.email,
       p.full_name,
       p.role,
       p.is_active,
       s.id AS student_id,
       s.student_number,
       s.batch_id,
       b.name AS batch_name,
       t.id AS teacher_id,
       t.employee_number
     FROM profiles p
     LEFT JOIN students s ON s.profile_id = p.id
     LEFT JOIN batches b ON b.id = s.batch_id
     LEFT JOIN teachers t ON t.profile_id = p.id
     WHERE p.id = ?`,
    profileId
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    isActive: toBool(row.is_active),
    studentId: row.student_id,
    studentNumber: row.student_number,
    batchId: row.batch_id,
    batchName: row.batch_name,
    teacherId: row.teacher_id,
    employeeNumber: row.employee_number,
  };
}

export async function verifyRequestSession(
  db: DbExecutor,
  token: string,
  secret: string
): Promise<{ user: AuthUser; sessionId: string } | null> {
  const payload = verifySessionToken(token, secret);
  if (!payload) {
    return null;
  }

  const nowIso = new Date().toISOString();
  const session = await db.get<{
    id: string;
    profile_id: string;
    expires_at: string;
    revoked_at: string | null;
  }>(
    `SELECT id, profile_id, expires_at, revoked_at
     FROM auth_sessions
     WHERE id = ? AND profile_id = ?`,
    payload.jti,
    payload.sub
  );

  if (!session || session.revoked_at !== null || session.expires_at <= nowIso) {
    return null;
  }

  const user = await loadAuthUserByProfileId(db, payload.sub);
  if (!user || !user.isActive || user.role !== payload.role) {
    return null;
  }

  return { user, sessionId: session.id };
}

export async function logoutSession(
  db: DbExecutor,
  sessionId: string,
  actorProfileId: string
): Promise<void> {
  const now = new Date().toISOString();
  await db.run(
    `UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    now,
    sessionId
  );
  await writeAuditLog(db, {
    actorProfileId,
    action: 'AUTH_LOGOUT',
    entityType: 'auth_session',
    entityId: sessionId,
  });
}

export async function changeUserPassword(
  db: DbExecutor,
  profileId: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const profile = await db.get<{ id: string; password_hash: string; is_active: number | boolean }>(
    `SELECT id, password_hash, is_active FROM profiles WHERE id = ?`,
    profileId
  );

  if (!profile || !toBool(profile.is_active)) {
    throw new AuthError(403, 'Account not found or inactive.');
  }

  const valid = await verifyPassword(currentPassword, profile.password_hash);
  if (!valid) {
    throw new AuthError(401, 'Current password is incorrect.');
  }

  const newHash = await hashPassword(newPassword);
  const now = new Date().toISOString();
  await db.run(
    `UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?`,
    newHash,
    now,
    profileId
  );

  await writeAuditLog(db, {
    actorProfileId: profileId,
    action: 'AUTH_PASSWORD_CHANGED',
    entityType: 'profile',
    entityId: profileId,
  });
}

export async function requestPasswordReset(db: DbExecutor, email: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  const profile = await db.get<{ id: string; is_active: number | boolean }>(
    `SELECT id, is_active FROM profiles WHERE email = ?`,
    normalizedEmail
  );

  if (profile && toBool(profile.is_active)) {
    await writeAuditLog(db, {
      actorProfileId: profile.id,
      action: 'AUTH_PASSWORD_RESET_REQUESTED',
      entityType: 'profile',
      entityId: profile.id,
      metadata: { email: normalizedEmail },
    });
  }
}

export async function getRoleOverview(
  db: DbExecutor,
  user: AuthUser
): Promise<RoleOverviewResponse> {
  const generatedAt = new Date().toISOString();
  if (user.role === 'admin') {
    const [
      studentsCountRow,
      teachersCountRow,
      batchesCountRow,
      subjectsCountRow,
      activeExamsRow,
      activeSessionsRow,
      auditCountRow,
      recentRows,
    ] = await Promise.all([
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM students`),
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM teachers`),
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM batches`),
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM subjects`),
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM exams WHERE status = 'active'`),
      db.get<{ c: number }>(
        `SELECT COUNT(*) as c FROM exam_sessions WHERE status IN ('IN_PROGRESS', 'AUTHORIZED', 'PENDING_AUTHORIZATION')`
      ),
      db.get<{ c: number }>(`SELECT COUNT(*) as c FROM audit_logs`),
      db.all<{
        id: string;
        actor_profile_id: string | null;
        actor_name: string | null;
        actor_email: string | null;
        actor_role: UserRole | null;
        action: string;
        entity_type: string;
        entity_id: string;
        metadata_json: unknown;
        created_at: string;
      }>(
        `SELECT a.id, a.actor_profile_id, p.full_name AS actor_name, p.email AS actor_email, p.role AS actor_role,
                a.action, a.entity_type, a.entity_id, a.metadata_json, a.created_at
         FROM audit_logs a
         LEFT JOIN profiles p ON p.id = a.actor_profile_id
         ORDER BY a.created_at DESC
         LIMIT 5`
      ),
    ]);

    return {
      role: 'admin',
      generatedAt,
      metrics: {
        totalStudents: Number(studentsCountRow?.c ?? 0),
        totalTeachers: Number(teachersCountRow?.c ?? 0),
        totalBatches: Number(batchesCountRow?.c ?? 0),
        totalSubjects: Number(subjectsCountRow?.c ?? 0),
        activeExams: Number(activeExamsRow?.c ?? 0),
        activeSessions: Number(activeSessionsRow?.c ?? 0),
      },
      recentAuditCount: Number(auditCountRow?.c ?? 0),
      recentAudits: recentRows.map((r) => ({
        id: r.id,
        actorProfileId: r.actor_profile_id,
        actorName: r.actor_name,
        actorEmail: r.actor_email,
        actorRole: r.actor_role,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        metadata: parseJsonCol<Record<string, unknown>>(r.metadata_json, {}),
        createdAt: r.created_at,
      })),
    };
  }

  if (user.role === 'teacher') {
    const assignedExams = user.teacherId
      ? Number(
          (
            await db.get<{ c: number }>(
              `SELECT COUNT(*) as c
               FROM teacher_exam_assignments tea
               JOIN exams e ON e.id = tea.exam_id
               WHERE tea.teacher_id = ?
                 AND e.status IN ('scheduled', 'active', 'completed')`,
              user.teacherId
            )
          )?.c ?? 0
        )
      : 0;
    const pendingVerifications = user.teacherId
      ? Number(
          (
            await db.get<{ c: number }>(
              `SELECT COUNT(*) as c FROM exam_sessions es
               JOIN teacher_exam_assignments tea ON tea.exam_id = es.exam_id
               WHERE tea.teacher_id = ? AND es.status IN ('PENDING_AUTHORIZATION', 'SUSPENDED')`,
              user.teacherId
            )
          )?.c ?? 0
        )
      : 0;

    return {
      role: 'teacher',
      generatedAt,
      metrics: {
        assignedExams,
        pendingVerifications,
      },
    };
  }

  const assignedStudentExams = user.studentId
    ? Number(
        (
          await db.get<{ c: number }>(
            `SELECT COUNT(DISTINCT e.id) as c
             FROM exams e
             LEFT JOIN exam_student_assignments esa ON esa.exam_id = e.id AND esa.student_id = ?
             LEFT JOIN exam_batch_assignments eba ON eba.exam_id = e.id AND eba.batch_id = ?
             WHERE (esa.id IS NOT NULL OR eba.id IS NOT NULL)
               AND e.status IN ('scheduled', 'active')`,
            user.studentId,
            user.batchId ?? null
          )
        )?.c ?? 0
      )
    : 0;

  const completedAttempts = user.studentId
    ? Number(
        (
          await db.get<{ c: number }>(
            `SELECT COUNT(*) as c FROM exam_sessions WHERE student_id = ? AND status IN ('SUBMITTED', 'AUTO_SUBMITTED')`,
            user.studentId
          )
        )?.c ?? 0
      )
    : 0;

  return {
    role: 'student',
    generatedAt,
    metrics: {
      assignedExams: assignedStudentExams,
      completedAttempts,
    },
  };
}
