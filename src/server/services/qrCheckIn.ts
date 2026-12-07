import crypto from 'node:crypto';
import type {
  ExamSessionStatus,
  ExamStatus,
  QrTokenPurpose,
  StudentCheckInState,
  TeacherExamCheckInItem,
  TeacherQrAuthorizeResult,
  TeacherQrValidationResult,
} from '../../shared/types.ts';
import { generateOpaqueToken, sha256Hex } from '../auth/crypto.ts';
import { writeAuditLog } from '../db/audit.ts';
import { toBool, withTransaction, type DbClient, type DbExecutor } from '../db/client.ts';
import type { ExamWsHub } from '../ws.ts';
import { DomainError } from './institution.ts';

export const QR_TOKEN_TTL_SECONDS = 120;
export const EARLY_CHECKIN_WINDOW_MS = 15 * 60 * 1000;

export class QrDomainError extends DomainError {
  code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(statusCode, message);
    this.code = code;
  }
}

interface StudentEligibilityRow {
  student_id: string;
  profile_id: string;
  student_name: string;
  student_number: string;
  batch_id: string | null;
  batch_name: string | null;
  is_active: number | boolean;
}

interface ExamMetaRow {
  id: string;
  title: string;
  instructions: string;
  subject_name: string;
  subject_code: string | null;
  duration_seconds: number;
  available_from: string;
  available_until: string;
  allow_manual_qr_fallback: number | boolean;
  status: ExamStatus;
}

async function loadActiveStudent(db: DbExecutor, studentId: string): Promise<StudentEligibilityRow> {
  const row = await db.get<StudentEligibilityRow>(
    `SELECT st.id AS student_id, st.profile_id, p.full_name AS student_name,
            st.student_number, st.batch_id, b.name AS batch_name, p.is_active
     FROM students st
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     WHERE st.id = ?`,
    studentId
  );

  if (!row || !toBool(row.is_active)) {
    throw new QrDomainError(403, 'Student account is inactive or unavailable.', 'STUDENT_INACTIVE');
  }
  return row;
}

async function isStudentAssignedToExam(
  db: DbExecutor,
  examId: string,
  studentId: string,
  batchId: string | null
): Promise<boolean> {
  const row = await db.get<{ ok: number }>(
    `SELECT 1 AS ok
     FROM exams e
     LEFT JOIN exam_student_assignments esa ON esa.exam_id = e.id AND esa.student_id = ?
     LEFT JOIN exam_batch_assignments eba ON eba.exam_id = e.id AND eba.batch_id = ?
     WHERE e.id = ? AND (esa.id IS NOT NULL OR eba.id IS NOT NULL)
     LIMIT 1`,
    studentId,
    batchId ?? null,
    examId
  );
  return Boolean(row);
}

async function loadExamForCheckIn(db: DbExecutor, examId: string): Promise<ExamMetaRow> {
  const row = await db.get<ExamMetaRow>(
    `SELECT e.id, e.title, e.instructions, s.name AS subject_name, s.code AS subject_code,
            e.duration_seconds, e.available_from, e.available_until,
            e.allow_manual_qr_fallback, e.status
     FROM exams e
     JOIN subjects s ON s.id = e.subject_id
     WHERE e.id = ?`,
    examId
  );

  if (!row || row.status === 'draft' || row.status === 'archived') {
    throw new QrDomainError(404, 'Examination not found.', 'EXAM_NOT_FOUND');
  }
  return row;
}

function assertExamOpenForCheckIn(exam: ExamMetaRow, nowMs: number): void {
  if (exam.status !== 'active') {
    throw new QrDomainError(
      409,
      exam.status === 'scheduled'
        ? 'Check-in is not open yet. Wait for the invigilator or administrator to activate this examination.'
        : 'This examination is no longer accepting check-ins.',
      'EXAM_NOT_OPEN'
    );
  }

  const fromMs = Date.parse(exam.available_from);
  const untilMs = Date.parse(exam.available_until);
  if (nowMs > untilMs) {
    throw new QrDomainError(409, 'The examination availability window has closed.', 'EXAM_WINDOW_CLOSED');
  }
  if (nowMs < fromMs - EARLY_CHECKIN_WINDOW_MS) {
    throw new QrDomainError(
      409,
      'Check-in opens 15 minutes before the scheduled start time.',
      'EXAM_NOT_OPEN_YET'
    );
  }
}

function mapCheckInState(params: {
  sessionId: string;
  exam: ExamMetaRow;
  student: StudentEligibilityRow;
  sessionStatus: ExamSessionStatus;
  authorizedAt: string | null;
  authorizedByName: string | null;
  qrToken: string | null;
  qrPurpose: QrTokenPurpose | null;
  qrExpiresAt: string | null;
  ttlSeconds: number;
}): StudentCheckInState {
  return {
    sessionId: params.sessionId,
    examId: params.exam.id,
    examTitle: params.exam.title,
    subjectName: params.exam.subject_name,
    subjectCode: params.exam.subject_code,
    durationSeconds: Number(params.exam.duration_seconds),
    availableFrom: params.exam.available_from,
    availableUntil: params.exam.available_until,
    instructions: params.exam.instructions,
    allowManualQrFallback: toBool(params.exam.allow_manual_qr_fallback),
    studentName: params.student.student_name,
    studentNumber: params.student.student_number,
    batchName: params.student.batch_name,
    sessionStatus: params.sessionStatus,
    authorizedAt: params.authorizedAt,
    authorizedByName: params.authorizedByName,
    qrToken: params.qrToken,
    qrPurpose: params.qrPurpose,
    qrExpiresAt: params.qrExpiresAt,
    ttlSeconds: params.ttlSeconds,
    serverNow: new Date().toISOString(),
  };
}

export async function createOrGetStudentCheckIn(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    examId: string;
    ttlSeconds?: number;
  },
  wsHub?: ExamWsHub
): Promise<StudentCheckInState> {
  const ttlSeconds = params.ttlSeconds ?? QR_TOKEN_TTL_SECONDS;
  const student = await loadActiveStudent(db, params.studentId);
  const exam = await loadExamForCheckIn(db, params.examId);

  if (!(await isStudentAssignedToExam(db, exam.id, student.student_id, student.batch_id))) {
    throw new QrDomainError(403, 'You are not assigned to this examination.', 'STUDENT_NOT_ELIGIBLE');
  }

  const nowMs = Date.now();
  assertExamOpenForCheckIn(exam, nowMs);

  const completedSession = await db.get<{ id: string; status: ExamSessionStatus }>(
    `SELECT id, status FROM exam_sessions
     WHERE exam_id = ? AND student_id = ? AND status IN ('SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED')
     ORDER BY created_at DESC LIMIT 1`,
    exam.id,
    student.student_id
  );

  if (completedSession) {
    throw new QrDomainError(
      409,
      'You have already completed or closed an attempt for this examination.',
      'ATTEMPT_ALREADY_CLOSED'
    );
  }

  const existingActive = await db.get<{
    id: string;
    status: ExamSessionStatus;
    authorized_at: string | null;
    authorized_by_name: string | null;
  }>(
    `SELECT es.id, es.status, es.authorized_at, ap.full_name AS authorized_by_name
     FROM exam_sessions es
     LEFT JOIN profiles ap ON ap.id = es.authorized_by
     WHERE es.exam_id = ? AND es.student_id = ?
       AND es.status IN ('PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED', 'RESUME_PENDING')
     LIMIT 1`,
    exam.id,
    student.student_id
  );

  if (existingActive && existingActive.status !== 'PENDING_AUTHORIZATION') {
    return mapCheckInState({
      sessionId: existingActive.id,
      exam,
      student,
      sessionStatus: existingActive.status,
      authorizedAt: existingActive.authorized_at,
      authorizedByName: existingActive.authorized_by_name,
      qrToken: null,
      qrPurpose: null,
      qrExpiresAt: null,
      ttlSeconds,
    });
  }

  const nowIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const sessionId = existingActive?.id ?? crypto.randomUUID();
  const qrId = crypto.randomUUID();

  await withTransaction(db, async (tx) => {
    if (!existingActive) {
      await tx.run(
        `INSERT INTO exam_sessions (id, exam_id, student_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'PENDING_AUTHORIZATION', ?, ?)`,
        sessionId,
        exam.id,
        student.student_id,
        nowIso,
        nowIso
      );
    } else {
      await tx.run(`UPDATE exam_sessions SET updated_at = ? WHERE id = ?`, nowIso, sessionId);
    }

    await tx.run(
      `UPDATE qr_tokens
       SET invalidated_at = ?
       WHERE session_id = ? AND redeemed_at IS NULL AND invalidated_at IS NULL`,
      nowIso,
      sessionId
    );

    await tx.run(
      `INSERT INTO qr_tokens (id, exam_id, student_id, session_id, token_hash, purpose, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'INITIAL_AUTH', ?, ?)`,
      qrId,
      exam.id,
      student.student_id,
      sessionId,
      tokenHash,
      expiresAtIso,
      nowIso
    );

    await writeAuditLog(tx, {
      actorProfileId: params.actorProfileId,
      action: 'STUDENT_QR_CHECKIN_CREATED',
      entityType: 'exam_session',
      entityId: sessionId,
      metadata: {
        examId: exam.id,
        studentId: student.student_id,
        qrTokenId: qrId,
      },
    });
  });

  await wsHub?.notifyExamTeachers(exam.id, {
    type: 'checkin:updated',
    examId: exam.id,
    sessionId,
    studentId: student.student_id,
    status: 'PENDING_AUTHORIZATION',
    serverNow: new Date().toISOString(),
  });

  return mapCheckInState({
    sessionId,
    exam,
    student,
    sessionStatus: 'PENDING_AUTHORIZATION',
    authorizedAt: null,
    authorizedByName: null,
    qrToken: rawToken,
    qrPurpose: 'INITIAL_AUTH',
    qrExpiresAt: expiresAtIso,
    ttlSeconds,
  });
}

export async function refreshStudentQrToken(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
    ttlSeconds?: number;
  }
): Promise<StudentCheckInState> {
  const ttlSeconds = params.ttlSeconds ?? QR_TOKEN_TTL_SECONDS;
  const student = await loadActiveStudent(db, params.studentId);

  const session = await db.get<{
    id: string;
    exam_id: string;
    student_id: string;
    status: ExamSessionStatus;
    authorized_at: string | null;
    authorized_by_name: string | null;
  }>(
    `SELECT es.id, es.exam_id, es.student_id, es.status, es.authorized_at, ap.full_name AS authorized_by_name
     FROM exam_sessions es
     LEFT JOIN profiles ap ON ap.id = es.authorized_by
     WHERE es.id = ? AND es.student_id = ?`,
    params.sessionId,
    student.student_id
  );

  if (!session) {
    throw new QrDomainError(404, 'Check-in session not found.', 'SESSION_NOT_FOUND');
  }

  const exam = await loadExamForCheckIn(db, session.exam_id);
  if (!(await isStudentAssignedToExam(db, exam.id, student.student_id, student.batch_id))) {
    throw new QrDomainError(403, 'You are not assigned to this examination.', 'STUDENT_NOT_ELIGIBLE');
  }

  if (session.status !== 'PENDING_AUTHORIZATION') {
    return mapCheckInState({
      sessionId: session.id,
      exam,
      student,
      sessionStatus: session.status,
      authorizedAt: session.authorized_at,
      authorizedByName: session.authorized_by_name,
      qrToken: null,
      qrPurpose: null,
      qrExpiresAt: null,
      ttlSeconds,
    });
  }

  const nowMs = Date.now();
  assertExamOpenForCheckIn(exam, nowMs);

  const nowIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const qrId = crypto.randomUUID();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE qr_tokens
       SET invalidated_at = ?
       WHERE session_id = ? AND redeemed_at IS NULL AND invalidated_at IS NULL`,
      nowIso,
      session.id
    );

    await tx.run(
      `INSERT INTO qr_tokens (id, exam_id, student_id, session_id, token_hash, purpose, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'INITIAL_AUTH', ?, ?)`,
      qrId,
      exam.id,
      student.student_id,
      session.id,
      tokenHash,
      expiresAtIso,
      nowIso
    );

    await tx.run(`UPDATE exam_sessions SET updated_at = ? WHERE id = ?`, nowIso, session.id);

    await writeAuditLog(tx, {
      actorProfileId: params.actorProfileId,
      action: 'STUDENT_QR_REFRESHED',
      entityType: 'exam_session',
      entityId: session.id,
      metadata: {
        examId: exam.id,
        studentId: student.student_id,
        qrTokenId: qrId,
      },
    });
  });

  return mapCheckInState({
    sessionId: session.id,
    exam,
    student,
    sessionStatus: 'PENDING_AUTHORIZATION',
    authorizedAt: null,
    authorizedByName: null,
    qrToken: rawToken,
    qrPurpose: 'INITIAL_AUTH',
    qrExpiresAt: expiresAtIso,
    ttlSeconds,
  });
}

export async function getStudentCheckInSessionState(
  db: DbExecutor,
  studentId: string,
  sessionId: string
): Promise<StudentCheckInState> {
  const student = await loadActiveStudent(db, studentId);
  const session = await db.get<{
    id: string;
    exam_id: string;
    status: ExamSessionStatus;
    authorized_at: string | null;
    authorized_by_name: string | null;
  }>(
    `SELECT es.id, es.exam_id, es.status, es.authorized_at, ap.full_name AS authorized_by_name
     FROM exam_sessions es
     LEFT JOIN profiles ap ON ap.id = es.authorized_by
     WHERE es.id = ? AND es.student_id = ?`,
    sessionId,
    student.student_id
  );

  if (!session) {
    throw new QrDomainError(404, 'Check-in session not found.', 'SESSION_NOT_FOUND');
  }

  const exam = await loadExamForCheckIn(db, session.exam_id);
  const activeQr = await db.get<{ purpose: QrTokenPurpose; expires_at: string }>(
    `SELECT purpose, expires_at
     FROM qr_tokens
     WHERE session_id = ? AND redeemed_at IS NULL AND invalidated_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    session.id
  );

  return mapCheckInState({
    sessionId: session.id,
    exam,
    student,
    sessionStatus: session.status,
    authorizedAt: session.authorized_at,
    authorizedByName: session.authorized_by_name,
    qrToken: null,
    qrPurpose: activeQr?.purpose ?? null,
    qrExpiresAt: activeQr?.expires_at ?? null,
    ttlSeconds: QR_TOKEN_TTL_SECONDS,
  });
}

interface QrLookupRow {
  qr_id: string;
  exam_id: string;
  student_id: string;
  session_id: string;
  purpose: QrTokenPurpose;
  expires_at: string;
  redeemed_at: string | null;
  invalidated_at: string | null;
  session_status: ExamSessionStatus;
  exam_title: string;
  exam_status: ExamStatus;
  available_from: string;
  available_until: string;
  allow_manual_qr_fallback: number | boolean;
  subject_name: string;
  subject_code: string | null;
  student_name: string;
  student_profile_id: string;
  student_number: string;
  batch_id: string | null;
  batch_name: string | null;
  profile_photo_path: string | null;
  student_is_active: number | boolean;
}

async function loadQrAndVerifyEligibility(
  db: DbExecutor,
  params: {
    rawToken: string;
    teacherId: string;
    expectedExamId?: string;
    entryMethod?: 'camera' | 'manual';
  }
): Promise<QrLookupRow> {
  const cleanedToken = params.rawToken.trim();
  if (!cleanedToken) {
    throw new QrDomainError(400, 'QR token is required.', 'TOKEN_INVALID');
  }

  const tokenHash = sha256Hex(cleanedToken);
  const row = await db.get<QrLookupRow>(
    `SELECT q.id AS qr_id, q.exam_id, q.student_id, q.session_id, q.purpose,
            q.expires_at, q.redeemed_at, q.invalidated_at,
            es.status AS session_status,
            e.title AS exam_title, e.status AS exam_status,
            e.available_from, e.available_until, e.allow_manual_qr_fallback,
            s.name AS subject_name, s.code AS subject_code,
            p.full_name AS student_name, p.id AS student_profile_id, p.is_active AS student_is_active,
            st.student_number, st.batch_id, b.name AS batch_name, st.profile_photo_path
     FROM qr_tokens q
     JOIN exam_sessions es ON es.id = q.session_id
     JOIN exams e ON e.id = q.exam_id
     JOIN subjects s ON s.id = e.subject_id
     JOIN students st ON st.id = q.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     WHERE q.token_hash = ?`,
    tokenHash
  );

  if (!row) {
    throw new QrDomainError(404, 'QR code is invalid or not recognized.', 'TOKEN_INVALID');
  }

  if (row.invalidated_at !== null) {
    throw new QrDomainError(
      409,
      'This QR code has been replaced by a newer refresh. Ask the student to display their latest QR code.',
      'TOKEN_INVALIDATED'
    );
  }

  if (row.redeemed_at !== null) {
    throw new QrDomainError(
      409,
      'This QR code has already been redeemed and cannot be reused.',
      'TOKEN_ALREADY_USED'
    );
  }

  const nowMs = Date.now();
  if (Date.parse(row.expires_at) <= nowMs) {
    throw new QrDomainError(
      410,
      'This QR code has expired. Ask the student to tap Refresh QR.',
      'TOKEN_EXPIRED'
    );
  }

  const teacherAssignment = await db.get<{ id: string }>(
    `SELECT id FROM teacher_exam_assignments WHERE teacher_id = ? AND exam_id = ?`,
    params.teacherId,
    row.exam_id
  );

  if (!teacherAssignment) {
    throw new QrDomainError(
      403,
      'You are not assigned as an invigilator for this examination.',
      'TEACHER_NOT_ASSIGNED'
    );
  }

  if (params.expectedExamId && params.expectedExamId !== 'all' && row.exam_id !== params.expectedExamId) {
    throw new QrDomainError(
      409,
      `This QR code belongs to a different examination (${row.exam_title}).`,
      'WRONG_EXAM'
    );
  }

  if (params.entryMethod === 'manual' && !toBool(row.allow_manual_qr_fallback)) {
    throw new QrDomainError(
      403,
      'Manual token entry is disabled for this examination. Use camera QR scanning.',
      'MANUAL_ENTRY_DISABLED'
    );
  }

  if (!toBool(row.student_is_active)) {
    throw new QrDomainError(403, 'Student account is deactivated.', 'STUDENT_INACTIVE');
  }

  if (!(await isStudentAssignedToExam(db, row.exam_id, row.student_id, row.batch_id))) {
    throw new QrDomainError(
      403,
      'This student is no longer assigned to this examination.',
      'STUDENT_NOT_ELIGIBLE'
    );
  }

  if (row.exam_status !== 'active') {
    throw new QrDomainError(
      409,
      'Examination must be Active before authorizing student check-ins.',
      'EXAM_NOT_OPEN'
    );
  }

  const fromMs = Date.parse(row.available_from);
  const untilMs = Date.parse(row.available_until);
  if (nowMs > untilMs || nowMs < fromMs - EARLY_CHECKIN_WINDOW_MS) {
    throw new QrDomainError(
      409,
      'Examination is outside its authorized check-in schedule window.',
      'EXAM_NOT_OPEN'
    );
  }

  if (row.purpose === 'INITIAL_AUTH' && row.session_status !== 'PENDING_AUTHORIZATION') {
    throw new QrDomainError(
      409,
      `Check-in session is currently ${row.session_status} and cannot be authorized again.`,
      'INVALID_SESSION_STATE'
    );
  }

  return row;
}

export async function validateTeacherQrToken(
  db: DbExecutor,
  params: {
    teacherId: string;
    token: string;
    expectedExamId?: string;
    entryMethod?: 'camera' | 'manual';
  }
): Promise<TeacherQrValidationResult> {
  const row = await loadQrAndVerifyEligibility(db, {
    rawToken: params.token,
    teacherId: params.teacherId,
    expectedExamId: params.expectedExamId,
    entryMethod: params.entryMethod,
  });

  const priorOther = await db.get<{ status: ExamSessionStatus }>(
    `SELECT status FROM exam_sessions
     WHERE exam_id = ? AND student_id = ? AND id != ?
       AND status != 'CANCELLED'
     ORDER BY created_at DESC LIMIT 1`,
    row.exam_id,
    row.student_id,
    row.session_id
  );

  return {
    valid: true,
    tokenId: row.qr_id,
    sessionId: row.session_id,
    purpose: row.purpose,
    expiresAt: row.expires_at,
    serverNow: new Date().toISOString(),
    sessionStatus: row.session_status,
    student: {
      id: row.student_id,
      fullName: row.student_name,
      studentNumber: row.student_number,
      batchName: row.batch_name,
      profilePhotoPath: row.profile_photo_path,
    },
    exam: {
      id: row.exam_id,
      title: row.exam_title,
      subjectName: row.subject_name,
      subjectCode: row.subject_code,
      allowManualQrFallback: toBool(row.allow_manual_qr_fallback),
    },
    previousAttemptWarning: priorOther
      ? `Prior session on record with status: ${priorOther.status}`
      : null,
  };
}

export async function authorizeTeacherQrToken(
  db: DbClient,
  params: {
    teacherId: string;
    teacherProfileId: string;
    teacherName: string;
    token: string;
    expectedExamId?: string;
    entryMethod?: 'camera' | 'manual';
    decision?: 'authorize' | 'reject';
    reason?: string;
  },
  wsHub?: ExamWsHub
): Promise<TeacherQrAuthorizeResult> {
  const decision = params.decision ?? 'authorize';

  const result = await withTransaction(db, async (tx) => {
    const row = await loadQrAndVerifyEligibility(tx, {
      rawToken: params.token,
      teacherId: params.teacherId,
      expectedExamId: params.expectedExamId,
      entryMethod: params.entryMethod,
    });

    const nowIso = new Date().toISOString();

    const redeemUpdate = await tx.run(
      `UPDATE qr_tokens
       SET redeemed_at = ?, redeemed_by = ?
       WHERE id = ?
         AND redeemed_at IS NULL
         AND invalidated_at IS NULL
         AND expires_at > ?`,
      nowIso,
      params.teacherProfileId,
      row.qr_id,
      nowIso
    );

    if (Number(redeemUpdate.changes) !== 1) {
      throw new QrDomainError(
        409,
        'This QR code was already redeemed or expired.',
        'TOKEN_ALREADY_USED'
      );
    }

    if (decision === 'authorize') {
      const sessUpdate = await tx.run(
        `UPDATE exam_sessions
         SET status = 'AUTHORIZED', authorized_by = ?, authorized_at = ?, updated_at = ?
         WHERE id = ? AND status = 'PENDING_AUTHORIZATION'`,
        params.teacherProfileId,
        nowIso,
        nowIso,
        row.session_id
      );

      if (Number(sessUpdate.changes) !== 1) {
        throw new QrDomainError(
          409,
          'Check-in session status changed concurrently.',
          'INVALID_SESSION_STATE'
        );
      }

      await writeAuditLog(tx, {
        actorProfileId: params.teacherProfileId,
        action: 'TEACHER_QR_AUTHORIZE',
        entityType: 'exam_session',
        entityId: row.session_id,
        metadata: {
          examId: row.exam_id,
          studentId: row.student_id,
          qrTokenId: row.qr_id,
          entryMethod: params.entryMethod ?? 'camera',
        },
      });

      return {
        studentProfileId: row.student_profile_id,
        payload: {
          sessionId: row.session_id,
          examId: row.exam_id,
          studentId: row.student_id,
          sessionStatus: 'AUTHORIZED' as ExamSessionStatus,
          authorizedAt: nowIso,
          authorizedByName: params.teacherName,
        },
      };
    }

    const reasonText = (params.reason ?? '').trim() || 'Declined during invigilator verification.';
    const cancelUpdate = await tx.run(
      `UPDATE exam_sessions
       SET status = 'CANCELLED', suspension_reason = ?, updated_at = ?
       WHERE id = ? AND status = 'PENDING_AUTHORIZATION'`,
      reasonText,
      nowIso,
      row.session_id
    );

    if (Number(cancelUpdate.changes) !== 1) {
      throw new QrDomainError(
        409,
        'Check-in session status changed concurrently.',
        'INVALID_SESSION_STATE'
      );
    }

    await writeAuditLog(tx, {
      actorProfileId: params.teacherProfileId,
      action: 'TEACHER_QR_REJECT',
      entityType: 'exam_session',
      entityId: row.session_id,
      metadata: {
        examId: row.exam_id,
        studentId: row.student_id,
        qrTokenId: row.qr_id,
        reason: reasonText,
      },
    });

    return {
      studentProfileId: row.student_profile_id,
      payload: {
        sessionId: row.session_id,
        examId: row.exam_id,
        studentId: row.student_id,
        sessionStatus: 'CANCELLED' as ExamSessionStatus,
        authorizedAt: null,
        authorizedByName: params.teacherName,
      },
    };
  });

  const serverNow = new Date().toISOString();
  wsHub?.notifyProfile(result.studentProfileId, {
    type: 'session:updated',
    sessionId: result.payload.sessionId,
    examId: result.payload.examId,
    status: result.payload.sessionStatus,
    authorizedAt: result.payload.authorizedAt,
    authorizedByName: result.payload.authorizedByName,
    serverNow,
  });

  await wsHub?.notifyExamTeachers(result.payload.examId, {
    type: 'checkin:updated',
    examId: result.payload.examId,
    sessionId: result.payload.sessionId,
    studentId: result.payload.studentId,
    status: result.payload.sessionStatus,
    serverNow,
  });

  return result.payload;
}

export async function listTeacherExamCheckIns(
  db: DbExecutor,
  teacherId: string,
  examId: string
): Promise<TeacherExamCheckInItem[]> {
  const assigned = await db.get(
    `SELECT id FROM teacher_exam_assignments WHERE teacher_id = ? AND exam_id = ?`,
    teacherId,
    examId
  );
  if (!assigned) {
    throw new QrDomainError(
      403,
      'You are not assigned to view sessions for this examination.',
      'TEACHER_NOT_ASSIGNED'
    );
  }

  const rows = await db.all<{
    session_id: string;
    student_id: string;
    student_name: string;
    student_number: string;
    batch_name: string | null;
    status: ExamSessionStatus;
    authorized_at: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT es.id AS session_id, es.student_id, p.full_name AS student_name,
            st.student_number, b.name AS batch_name, es.status,
            es.authorized_at, es.created_at, es.updated_at
     FROM exam_sessions es
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     WHERE es.exam_id = ?
     ORDER BY
       CASE es.status
         WHEN 'PENDING_AUTHORIZATION' THEN 1
         WHEN 'AUTHORIZED' THEN 2
         WHEN 'IN_PROGRESS' THEN 3
         ELSE 4
       END,
       es.updated_at DESC`,
    examId
  );

  return rows.map((r) => ({
    sessionId: r.session_id,
    studentId: r.student_id,
    studentName: r.student_name,
    studentNumber: r.student_number,
    batchName: r.batch_name,
    status: r.status,
    authorizedAt: r.authorized_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}
