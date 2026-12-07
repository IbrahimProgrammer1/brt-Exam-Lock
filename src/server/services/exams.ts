import crypto from 'node:crypto';
import type {
  ExamBatchAssignmentRecord,
  ExamDetailRecord,
  ExamRecord,
  ExamSessionStatus,
  ExamStatus,
  ExamStudentAssignmentRecord,
  ExamTeacherAssignmentRecord,
  StudentAssignedExamRecord,
  TeacherAssignedExamRecord,
  ViolationPolicy,
} from '../../shared/types.ts';
import { writeAuditLog } from '../db/audit.ts';
import {
  parseJsonCol,
  toBool,
  withTransaction,
  type DbClient,
  type DbExecutor,
  type SqlParam,
} from '../db/client.ts';
import { DomainError } from './institution.ts';

interface ExamRow {
  id: string;
  title: string;
  description: string;
  instructions: string;
  subject_id: string;
  subject_name: string;
  subject_code: string | null;
  question_bank_id: string;
  question_bank_name: string;
  published_questions_in_bank: number;
  duration_seconds: number;
  available_from: string;
  available_until: string;
  total_marks: number;
  passing_marks: number;
  questions_to_select: number;
  randomize_questions: number | boolean;
  randomize_options: number | boolean;
  allow_previous_navigation: number | boolean;
  allow_manual_qr_fallback: number | boolean;
  result_release_at: string | null;
  results_released: number | boolean;
  show_explanations: number | boolean;
  status: ExamStatus;
  violation_policy_json: unknown;
  assigned_batch_count: number;
  assigned_student_count: number;
  assigned_teacher_count: number;
  session_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExamUpsertInput {
  title: string;
  description?: string;
  instructions?: string;
  subjectId: string;
  questionBankId: string;
  durationSeconds: number;
  availableFrom: string;
  availableUntil: string;
  totalMarks: number;
  passingMarks: number;
  questionsToSelect: number;
  randomizeQuestions?: boolean;
  randomizeOptions?: boolean;
  allowPreviousNavigation?: boolean;
  allowManualQrFallback?: boolean;
  resultReleaseAt?: string | null;
  showExplanations?: boolean;
  violationPolicy?: Partial<ViolationPolicy>;
}

export interface ExamAssignmentsInput {
  batchIds: string[];
  studentIds: string[];
  teachers: Array<{
    teacherId: string;
    canSuspend?: boolean;
    canResume?: boolean;
  }>;
}

const DEFAULT_POLICY: ViolationPolicy = {
  warningThreshold: 1,
  suspendThreshold: 2,
  requireFullscreen: true,
};

function parseViolationPolicy(raw: unknown): ViolationPolicy {
  const parsed = parseJsonCol<Partial<ViolationPolicy>>(raw, {});
  return {
    warningThreshold: Number.isInteger(parsed.warningThreshold) ? parsed.warningThreshold! : 1,
    suspendThreshold: Number.isInteger(parsed.suspendThreshold) ? parsed.suspendThreshold! : 2,
    requireFullscreen: parsed.requireFullscreen ?? true,
  };
}

function normalizeViolationPolicy(input?: Partial<ViolationPolicy>): ViolationPolicy {
  const warningThreshold = input?.warningThreshold ?? DEFAULT_POLICY.warningThreshold;
  const suspendThreshold = input?.suspendThreshold ?? DEFAULT_POLICY.suspendThreshold;
  const requireFullscreen = input?.requireFullscreen ?? DEFAULT_POLICY.requireFullscreen;

  if (!Number.isInteger(warningThreshold) || warningThreshold < 0 || warningThreshold > 20) {
    throw new DomainError(400, 'Warning threshold must be an integer between 0 and 20.');
  }
  if (!Number.isInteger(suspendThreshold) || suspendThreshold < 1 || suspendThreshold > 20) {
    throw new DomainError(400, 'Suspend threshold must be an integer between 1 and 20.');
  }
  if (suspendThreshold < warningThreshold) {
    throw new DomainError(400, 'Suspend threshold cannot be lower than the warning threshold.');
  }

  return {
    warningThreshold,
    suspendThreshold,
    requireFullscreen: Boolean(requireFullscreen),
  };
}

function parseIsoTimestamp(raw: string, label: string): string {
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new DomainError(400, `${label} must be a valid date and time.`);
  }
  return new Date(ms).toISOString();
}

function mapExamRow(row: ExamRow): ExamRecord {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    instructions: row.instructions,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    subjectCode: row.subject_code,
    questionBankId: row.question_bank_id,
    questionBankName: row.question_bank_name,
    publishedQuestionsInBank: Number(row.published_questions_in_bank ?? 0),
    durationSeconds: Number(row.duration_seconds),
    availableFrom: row.available_from,
    availableUntil: row.available_until,
    totalMarks: Number(row.total_marks),
    passingMarks: Number(row.passing_marks),
    questionsToSelect: Number(row.questions_to_select),
    randomizeQuestions: toBool(row.randomize_questions),
    randomizeOptions: toBool(row.randomize_options),
    allowPreviousNavigation: toBool(row.allow_previous_navigation),
    allowManualQrFallback: toBool(row.allow_manual_qr_fallback),
    resultReleaseAt: row.result_release_at,
    resultsReleased: toBool(row.results_released),
    showExplanations: toBool(row.show_explanations),
    status: row.status,
    violationPolicy: parseViolationPolicy(row.violation_policy_json),
    assignedBatchCount: Number(row.assigned_batch_count ?? 0),
    assignedStudentCount: Number(row.assigned_student_count ?? 0),
    assignedTeacherCount: Number(row.assigned_teacher_count ?? 0),
    sessionCount: Number(row.session_count ?? 0),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const EXAM_SELECT_SQL = `
  SELECT e.*,
         s.name AS subject_name,
         s.code AS subject_code,
         qb.name AS question_bank_name,
         (SELECT COUNT(*) FROM questions q WHERE q.question_bank_id = e.question_bank_id AND q.status = 'published') AS published_questions_in_bank,
         (SELECT COUNT(*) FROM exam_batch_assignments eba WHERE eba.exam_id = e.id) AS assigned_batch_count,
         (SELECT COUNT(*) FROM exam_student_assignments esa WHERE esa.exam_id = e.id) AS assigned_student_count,
         (SELECT COUNT(*) FROM teacher_exam_assignments tea WHERE tea.exam_id = e.id) AS assigned_teacher_count,
         (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id) AS session_count
  FROM exams e
  JOIN subjects s ON s.id = e.subject_id
  JOIN question_banks qb ON qb.id = e.question_bank_id
`;

export async function listExams(
  db: DbExecutor,
  filters?: { status?: ExamStatus | 'all'; subjectId?: string; search?: string }
): Promise<ExamRecord[]> {
  const conditions: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.status && filters.status !== 'all') {
    conditions.push('e.status = ?');
    params.push(filters.status);
  }
  if (filters?.subjectId && filters.subjectId !== 'all') {
    conditions.push('e.subject_id = ?');
    params.push(filters.subjectId);
  }
  if (filters?.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    conditions.push('(LOWER(e.title) LIKE ? OR LOWER(s.name) LIKE ? OR LOWER(qb.name) LIKE ?)');
    params.push(q, q, q);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.all<ExamRow>(
    `${EXAM_SELECT_SQL} ${whereSql} ORDER BY e.updated_at DESC, e.available_from ASC`,
    ...params
  );

  return rows.map(mapExamRow);
}

export async function getExamDetail(db: DbExecutor, examId: string): Promise<ExamDetailRecord> {
  const row = await db.get<ExamRow>(`${EXAM_SELECT_SQL} WHERE e.id = ?`, examId);
  if (!row) {
    throw new DomainError(404, 'Examination not found.');
  }

  const [assignedBatches, assignedStudents, assignedTeachers] = await Promise.all([
    db.all<{ batch_id: string; name: string; student_count: number }>(
      `SELECT b.id AS batch_id, b.name, COUNT(s.id) AS student_count
       FROM exam_batch_assignments eba
       JOIN batches b ON b.id = eba.batch_id
       LEFT JOIN students s ON s.batch_id = b.id
       WHERE eba.exam_id = ?
       GROUP BY b.id
       ORDER BY b.name ASC`,
      examId
    ),
    db.all<{
      student_id: string;
      profile_id: string;
      full_name: string;
      email: string;
      student_number: string;
      batch_name: string | null;
    }>(
      `SELECT st.id AS student_id, p.id AS profile_id, p.full_name, p.email, st.student_number, b.name AS batch_name
       FROM exam_student_assignments esa
       JOIN students st ON st.id = esa.student_id
       JOIN profiles p ON p.id = st.profile_id
       LEFT JOIN batches b ON b.id = st.batch_id
       WHERE esa.exam_id = ?
       ORDER BY p.full_name ASC`,
      examId
    ),
    db.all<{
      teacher_id: string;
      profile_id: string;
      full_name: string;
      email: string;
      employee_number: string | null;
      can_suspend: number | boolean;
      can_resume: number | boolean;
    }>(
      `SELECT t.id AS teacher_id, p.id AS profile_id, p.full_name, p.email, t.employee_number,
              tea.can_suspend, tea.can_resume
       FROM teacher_exam_assignments tea
       JOIN teachers t ON t.id = tea.teacher_id
       JOIN profiles p ON p.id = t.profile_id
       WHERE tea.exam_id = ?
       ORDER BY p.full_name ASC`,
      examId
    ),
  ]);

  return {
    ...mapExamRow(row),
    assignedBatches: assignedBatches.map(
      (b): ExamBatchAssignmentRecord => ({
        batchId: b.batch_id,
        name: b.name,
        studentCount: Number(b.student_count ?? 0),
      })
    ),
    assignedStudents: assignedStudents.map(
      (s): ExamStudentAssignmentRecord => ({
        studentId: s.student_id,
        profileId: s.profile_id,
        fullName: s.full_name,
        email: s.email,
        studentNumber: s.student_number,
        batchName: s.batch_name,
      })
    ),
    assignedTeachers: assignedTeachers.map(
      (t): ExamTeacherAssignmentRecord => ({
        teacherId: t.teacher_id,
        profileId: t.profile_id,
        fullName: t.full_name,
        email: t.email,
        employeeNumber: t.employee_number,
        canSuspend: toBool(t.can_suspend),
        canResume: toBool(t.can_resume),
      })
    ),
  };
}

async function validateExamUpsert(db: DbExecutor, input: ExamUpsertInput) {
  const title = input.title.trim();
  if (!title) {
    throw new DomainError(400, 'Examination title is required.');
  }

  const subject = await db.get(`SELECT id FROM subjects WHERE id = ?`, input.subjectId);
  if (!subject) {
    throw new DomainError(400, 'Selected subject does not exist.');
  }

  const bank = await db.get<{ id: string; subject_id: string }>(
    `SELECT id, subject_id FROM question_banks WHERE id = ?`,
    input.questionBankId
  );
  if (!bank) {
    throw new DomainError(400, 'Selected question bank does not exist.');
  }
  if (bank.subject_id !== input.subjectId) {
    throw new DomainError(400, 'Selected question bank belongs to a different subject.');
  }

  if (!Number.isInteger(input.durationSeconds) || input.durationSeconds < 60 || input.durationSeconds > 28800) {
    throw new DomainError(400, 'Duration must be between 1 minute and 8 hours.');
  }

  const availableFrom = parseIsoTimestamp(input.availableFrom, 'Available from');
  const availableUntil = parseIsoTimestamp(input.availableUntil, 'Available until');
  if (Date.parse(availableUntil) <= Date.parse(availableFrom)) {
    throw new DomainError(400, 'Closing time must be strictly after the start time.');
  }

  if (!Number.isFinite(input.totalMarks) || input.totalMarks <= 0) {
    throw new DomainError(400, 'Total marks must be greater than zero.');
  }
  if (!Number.isFinite(input.passingMarks) || input.passingMarks < 0 || input.passingMarks > input.totalMarks) {
    throw new DomainError(400, 'Passing marks must be between 0 and total marks.');
  }
  if (!Number.isInteger(input.questionsToSelect) || input.questionsToSelect < 1) {
    throw new DomainError(400, 'Questions to select must be at least 1.');
  }

  const resultReleaseAt =
    input.resultReleaseAt && input.resultReleaseAt.trim()
      ? parseIsoTimestamp(input.resultReleaseAt, 'Result release time')
      : null;

  const violationPolicy = normalizeViolationPolicy(input.violationPolicy);

  return {
    title,
    description: (input.description ?? '').trim(),
    instructions: (input.instructions ?? '').trim(),
    subjectId: input.subjectId,
    questionBankId: input.questionBankId,
    durationSeconds: input.durationSeconds,
    availableFrom,
    availableUntil,
    totalMarks: Number(input.totalMarks),
    passingMarks: Number(input.passingMarks),
    questionsToSelect: input.questionsToSelect,
    randomizeQuestions: input.randomizeQuestions ?? true,
    randomizeOptions: input.randomizeOptions ?? true,
    allowPreviousNavigation: input.allowPreviousNavigation ?? true,
    allowManualQrFallback: input.allowManualQrFallback ?? false,
    resultReleaseAt,
    showExplanations: input.showExplanations ?? false,
    violationPolicy,
  };
}

export async function createExam(
  db: DbClient,
  actorProfileId: string,
  input: ExamUpsertInput
): Promise<ExamDetailRecord> {
  const normalized = await validateExamUpsert(db, input);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO exams (
         id, title, description, instructions, subject_id, question_bank_id,
         duration_seconds, available_from, available_until, total_marks, passing_marks,
         questions_to_select, randomize_questions, randomize_options,
         allow_previous_navigation, allow_manual_qr_fallback, result_release_at,
         results_released, show_explanations, status, violation_policy_json, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, 'draft', ?, ?, ?, ?)`,
      id,
      normalized.title,
      normalized.description,
      normalized.instructions,
      normalized.subjectId,
      normalized.questionBankId,
      normalized.durationSeconds,
      normalized.availableFrom,
      normalized.availableUntil,
      normalized.totalMarks,
      normalized.passingMarks,
      normalized.questionsToSelect,
      tx.bool(normalized.randomizeQuestions),
      tx.bool(normalized.randomizeOptions),
      tx.bool(normalized.allowPreviousNavigation),
      tx.bool(normalized.allowManualQrFallback),
      normalized.resultReleaseAt,
      tx.bool(normalized.showExplanations),
      JSON.stringify(normalized.violationPolicy),
      actorProfileId,
      now,
      now
    );

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_EXAM_CREATE',
      entityType: 'exam',
      entityId: id,
      metadata: {
        title: normalized.title,
        subjectId: normalized.subjectId,
        questionBankId: normalized.questionBankId,
        questionsToSelect: normalized.questionsToSelect,
      },
    });
  });

  return getExamDetail(db, id);
}

export async function updateExam(
  db: DbClient,
  actorProfileId: string,
  examId: string,
  input: ExamUpsertInput
): Promise<ExamDetailRecord> {
  const existing = await getExamDetail(db, examId);
  const normalized = await validateExamUpsert(db, input);

  if (existing.sessionCount > 0) {
    if (
      existing.subjectId !== normalized.subjectId ||
      existing.questionBankId !== normalized.questionBankId ||
      existing.questionsToSelect !== normalized.questionsToSelect
    ) {
      throw new DomainError(
        409,
        'Cannot change subject, question bank, or question count after exam sessions exist.'
      );
    }
  }

  if (existing.status === 'scheduled' || existing.status === 'active') {
    const publishedCountRow = await db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM questions WHERE question_bank_id = ? AND status = 'published'`,
      normalized.questionBankId
    );
    const publishedCount = Number(publishedCountRow?.c ?? 0);
    if (publishedCount < normalized.questionsToSelect) {
      throw new DomainError(
        400,
        `Question bank only has ${publishedCount} published questions, fewer than the ${normalized.questionsToSelect} required.`
      );
    }
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE exams
       SET title = ?, description = ?, instructions = ?, subject_id = ?, question_bank_id = ?,
           duration_seconds = ?, available_from = ?, available_until = ?, total_marks = ?, passing_marks = ?,
           questions_to_select = ?, randomize_questions = ?, randomize_options = ?,
           allow_previous_navigation = ?, allow_manual_qr_fallback = ?, result_release_at = ?,
           show_explanations = ?, violation_policy_json = ?, updated_at = ?
       WHERE id = ?`,
      normalized.title,
      normalized.description,
      normalized.instructions,
      normalized.subjectId,
      normalized.questionBankId,
      normalized.durationSeconds,
      normalized.availableFrom,
      normalized.availableUntil,
      normalized.totalMarks,
      normalized.passingMarks,
      normalized.questionsToSelect,
      tx.bool(normalized.randomizeQuestions),
      tx.bool(normalized.randomizeOptions),
      tx.bool(normalized.allowPreviousNavigation),
      tx.bool(normalized.allowManualQrFallback),
      normalized.resultReleaseAt,
      tx.bool(normalized.showExplanations),
      JSON.stringify(normalized.violationPolicy),
      now,
      examId
    );

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_EXAM_UPDATE',
      entityType: 'exam',
      entityId: examId,
      metadata: { title: normalized.title, status: existing.status },
    });
  });

  return getExamDetail(db, examId);
}

const ALLOWED_STATUS_TRANSITIONS: Record<ExamStatus, ExamStatus[]> = {
  draft: ['scheduled', 'active', 'archived'],
  scheduled: ['draft', 'active', 'completed', 'archived'],
  active: ['completed', 'archived'],
  completed: ['archived'],
  archived: ['draft'],
};

export async function updateExamStatus(
  db: DbClient,
  actorProfileId: string,
  examId: string,
  nextStatus: ExamStatus
): Promise<ExamDetailRecord> {
  const existing = await getExamDetail(db, examId);
  if (existing.status === nextStatus) {
    return existing;
  }

  if (!ALLOWED_STATUS_TRANSITIONS[existing.status].includes(nextStatus)) {
    throw new DomainError(
      400,
      `Cannot transition examination from "${existing.status}" to "${nextStatus}".`
    );
  }

  if (nextStatus === 'scheduled' || nextStatus === 'active') {
    if (existing.publishedQuestionsInBank < existing.questionsToSelect) {
      throw new DomainError(
        400,
        `Cannot ${nextStatus === 'active' ? 'activate' : 'schedule'} examination: question bank has ${existing.publishedQuestionsInBank} published questions, but ${existing.questionsToSelect} are required.`
      );
    }
  }

  if (nextStatus === 'active') {
    if (Date.parse(existing.availableUntil) <= Date.now()) {
      throw new DomainError(
        400,
        'Cannot activate an examination whose closing time has already passed. Extend the availability window first.'
      );
    }
    if (existing.assignedBatchCount === 0 && existing.assignedStudentCount === 0) {
      throw new DomainError(
        400,
        'Assign at least one batch or student before activating this examination.'
      );
    }
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(`UPDATE exams SET status = ?, updated_at = ? WHERE id = ?`, nextStatus, now, examId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_EXAM_STATUS_CHANGE',
      entityType: 'exam',
      entityId: examId,
      metadata: {
        fromStatus: existing.status,
        toStatus: nextStatus,
        title: existing.title,
      },
    });
  });

  return getExamDetail(db, examId);
}

export async function deleteExam(
  db: DbClient,
  actorProfileId: string,
  examId: string
): Promise<void> {
  const existing = await getExamDetail(db, examId);
  if (existing.sessionCount > 0) {
    throw new DomainError(
      409,
      'Cannot delete an examination that already has student sessions. Archive it instead.'
    );
  }
  if (existing.status === 'active' || existing.status === 'scheduled' || existing.status === 'completed') {
    throw new DomainError(
      409,
      'Only draft or archived examinations can be deleted. Archive this examination first.'
    );
  }

  await withTransaction(db, async (tx) => {
    await tx.run(`DELETE FROM exams WHERE id = ?`, examId);
    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_EXAM_DELETE',
      entityType: 'exam',
      entityId: examId,
      metadata: { title: existing.title },
    });
  });
}

export async function setExamAssignments(
  db: DbClient,
  actorProfileId: string,
  examId: string,
  input: ExamAssignmentsInput
): Promise<ExamDetailRecord> {
  await getExamDetail(db, examId);

  const uniqueBatchIds = Array.from(new Set(input.batchIds.map((s) => s.trim()).filter(Boolean)));
  const uniqueStudentIds = Array.from(new Set(input.studentIds.map((s) => s.trim()).filter(Boolean)));
  const teacherMap = new Map<string, { canSuspend: boolean; canResume: boolean }>();
  for (const t of input.teachers) {
    const id = t.teacherId.trim();
    if (id) {
      teacherMap.set(id, {
        canSuspend: t.canSuspend ?? true,
        canResume: t.canResume ?? true,
      });
    }
  }

  for (const batchId of uniqueBatchIds) {
    if (!(await db.get(`SELECT id FROM batches WHERE id = ?`, batchId))) {
      throw new DomainError(400, `Batch "${batchId}" does not exist.`);
    }
  }
  for (const studentId of uniqueStudentIds) {
    if (!(await db.get(`SELECT id FROM students WHERE id = ?`, studentId))) {
      throw new DomainError(400, `Student "${studentId}" does not exist.`);
    }
  }
  for (const teacherId of teacherMap.keys()) {
    if (!(await db.get(`SELECT id FROM teachers WHERE id = ?`, teacherId))) {
      throw new DomainError(400, `Teacher "${teacherId}" does not exist.`);
    }
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(`DELETE FROM exam_batch_assignments WHERE exam_id = ?`, examId);
    for (const batchId of uniqueBatchIds) {
      await tx.run(
        `INSERT INTO exam_batch_assignments (id, exam_id, batch_id, created_at) VALUES (?, ?, ?, ?)`,
        crypto.randomUUID(),
        examId,
        batchId,
        now
      );
    }

    await tx.run(`DELETE FROM exam_student_assignments WHERE exam_id = ?`, examId);
    for (const studentId of uniqueStudentIds) {
      await tx.run(
        `INSERT INTO exam_student_assignments (id, exam_id, student_id, created_at) VALUES (?, ?, ?, ?)`,
        crypto.randomUUID(),
        examId,
        studentId,
        now
      );
    }

    await tx.run(`DELETE FROM teacher_exam_assignments WHERE exam_id = ?`, examId);
    for (const [teacherId, perms] of teacherMap.entries()) {
      await tx.run(
        `INSERT INTO teacher_exam_assignments (id, teacher_id, exam_id, can_suspend, can_resume, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        teacherId,
        examId,
        tx.bool(perms.canSuspend),
        tx.bool(perms.canResume),
        now
      );
    }

    await tx.run(`UPDATE exams SET updated_at = ? WHERE id = ?`, now, examId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_EXAM_ASSIGNMENTS_UPDATED',
      entityType: 'exam',
      entityId: examId,
      metadata: {
        batchCount: uniqueBatchIds.length,
        studentCount: uniqueStudentIds.length,
        teacherCount: teacherMap.size,
      },
    });
  });

  return getExamDetail(db, examId);
}

// --- Teacher Assigned Exams View ---

export async function listTeacherAssignedExams(
  db: DbExecutor,
  teacherId: string
): Promise<TeacherAssignedExamRecord[]> {
  const rows = await db.all<{
    id: string;
    title: string;
    subject_name: string;
    subject_code: string | null;
    status: ExamStatus;
    duration_seconds: number;
    available_from: string;
    available_until: string;
    total_marks: number;
    questions_to_select: number;
    allow_manual_qr_fallback: number | boolean;
    can_suspend: number | boolean;
    can_resume: number | boolean;
    assigned_students_count: number;
    pending_auth_count: number;
    in_progress_count: number;
    suspended_count: number;
  }>(
    `SELECT e.id, e.title, s.name AS subject_name, s.code AS subject_code, e.status,
            e.duration_seconds, e.available_from, e.available_until, e.total_marks,
            e.questions_to_select, e.allow_manual_qr_fallback,
            tea.can_suspend, tea.can_resume,
            (
              SELECT COUNT(DISTINCT st.id)
              FROM students st
              JOIN profiles p ON p.id = st.profile_id AND p.is_active = TRUE
              LEFT JOIN exam_student_assignments esa ON esa.exam_id = e.id AND esa.student_id = st.id
              LEFT JOIN exam_batch_assignments eba ON eba.exam_id = e.id AND eba.batch_id = st.batch_id
              WHERE esa.id IS NOT NULL OR eba.id IS NOT NULL
            ) AS assigned_students_count,
            (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id AND es.status IN ('PENDING_AUTHORIZATION', 'RESUME_PENDING')) AS pending_auth_count,
            (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id AND es.status = 'IN_PROGRESS') AS in_progress_count,
            (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id AND es.status = 'SUSPENDED') AS suspended_count
     FROM teacher_exam_assignments tea
     JOIN exams e ON e.id = tea.exam_id
     JOIN subjects s ON s.id = e.subject_id
     WHERE tea.teacher_id = ?
       AND e.status IN ('scheduled', 'active', 'completed')
     ORDER BY
       CASE e.status WHEN 'active' THEN 1 WHEN 'scheduled' THEN 2 ELSE 3 END,
       e.available_from ASC`,
    teacherId
  );

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    subjectName: r.subject_name,
    subjectCode: r.subject_code,
    status: r.status,
    durationSeconds: Number(r.duration_seconds),
    availableFrom: r.available_from,
    availableUntil: r.available_until,
    totalMarks: Number(r.total_marks),
    questionsToSelect: Number(r.questions_to_select),
    allowManualQrFallback: toBool(r.allow_manual_qr_fallback),
    canSuspend: toBool(r.can_suspend),
    canResume: toBool(r.can_resume),
    assignedStudentsCount: Number(r.assigned_students_count ?? 0),
    pendingAuthorizationCount: Number(r.pending_auth_count ?? 0),
    inProgressCount: Number(r.in_progress_count ?? 0),
    suspendedCount: Number(r.suspended_count ?? 0),
  }));
}

// --- Student Assigned Exams View (strictly assignment-gated) ---

export async function listStudentAssignedExams(
  db: DbExecutor,
  studentId: string
): Promise<StudentAssignedExamRecord[]> {
  const studentRow = await db.get<{
    id: string;
    batch_id: string | null;
    is_active: number | boolean;
  }>(
    `SELECT st.id, st.batch_id, p.is_active
     FROM students st
     JOIN profiles p ON p.id = st.profile_id
     WHERE st.id = ?`,
    studentId
  );

  if (!studentRow || !toBool(studentRow.is_active)) {
    return [];
  }

  const rows = await db.all<{
    id: string;
    title: string;
    description: string;
    instructions: string;
    subject_name: string;
    subject_code: string | null;
    status: ExamStatus;
    duration_seconds: number;
    available_from: string;
    available_until: string;
    total_marks: number;
    passing_marks: number;
    questions_to_select: number;
    allow_previous_navigation: number | boolean;
    violation_policy_json: unknown;
    results_released: number | boolean;
    result_release_at: string | null;
    session_id: string | null;
    session_status: ExamSessionStatus | null;
    ends_at: string | null;
  }>(
    `SELECT
       e.id, e.title, e.description, e.instructions,
       s.name AS subject_name, s.code AS subject_code,
       e.status, e.duration_seconds, e.available_from, e.available_until,
       e.total_marks, e.passing_marks, e.questions_to_select,
       e.allow_previous_navigation, e.violation_policy_json, e.results_released, e.result_release_at,
       (SELECT es.id FROM exam_sessions es WHERE es.exam_id = e.id AND es.student_id = ? ORDER BY es.created_at DESC LIMIT 1) AS session_id,
       (SELECT es.status FROM exam_sessions es WHERE es.exam_id = e.id AND es.student_id = ? ORDER BY es.created_at DESC LIMIT 1) AS session_status,
       (SELECT es.ends_at FROM exam_sessions es WHERE es.exam_id = e.id AND es.student_id = ? ORDER BY es.created_at DESC LIMIT 1) AS ends_at
     FROM exams e
     JOIN subjects s ON s.id = e.subject_id
     WHERE (
       EXISTS (SELECT 1 FROM exam_student_assignments esa WHERE esa.exam_id = e.id AND esa.student_id = ?)
       OR EXISTS (SELECT 1 FROM exam_batch_assignments eba WHERE eba.exam_id = e.id AND eba.batch_id = ?)
     )
       AND e.status IN ('scheduled', 'active', 'completed')
     ORDER BY
       CASE e.status WHEN 'active' THEN 1 WHEN 'scheduled' THEN 2 ELSE 3 END,
       e.available_from ASC`,
    studentId,
    studentId,
    studentId,
    studentId,
    studentRow.batch_id ?? null
  );

  const nowMs = Date.now();
  return rows.map((r) => {
    const policy = parseViolationPolicy(r.violation_policy_json);
    const fromMs = Date.parse(r.available_from);
    const untilMs = Date.parse(r.available_until);
    const releaseMs = r.result_release_at ? Date.parse(r.result_release_at) : Number.NaN;
    const effectivelyReleased =
      toBool(r.results_released) || (!Number.isNaN(releaseMs) && nowMs >= releaseMs);

    let availabilityWindow: 'upcoming' | 'open' | 'closed';
    if (r.status === 'completed' || nowMs > untilMs) {
      availabilityWindow = 'closed';
    } else if (nowMs < fromMs) {
      availabilityWindow = 'upcoming';
    } else {
      availabilityWindow = 'open';
    }

    return {
      id: r.id,
      title: r.title,
      description: r.description,
      instructions: r.instructions,
      subjectName: r.subject_name,
      subjectCode: r.subject_code,
      status: r.status,
      durationSeconds: Number(r.duration_seconds),
      availableFrom: r.available_from,
      availableUntil: r.available_until,
      totalMarks: Number(r.total_marks),
      passingMarks: Number(r.passing_marks),
      questionsToSelect: Number(r.questions_to_select),
      allowPreviousNavigation: toBool(r.allow_previous_navigation),
      requireFullscreen: policy.requireFullscreen,
      resultsReleased: effectivelyReleased,
      availabilityWindow,
      sessionId: r.session_id,
      sessionStatus: r.session_status,
      endsAt: r.ends_at,
    };
  });
}

export async function getStudentAssignedExam(
  db: DbExecutor,
  studentId: string,
  examId: string
): Promise<StudentAssignedExamRecord> {
  const examExists = await db.get<{ id: string; status: ExamStatus }>(
    `SELECT id, status FROM exams WHERE id = ?`,
    examId
  );
  if (!examExists || examExists.status === 'draft' || examExists.status === 'archived') {
    throw new DomainError(404, 'Examination not found.');
  }

  const assigned = (await listStudentAssignedExams(db, studentId)).find((e) => e.id === examId);
  if (!assigned) {
    throw new DomainError(403, 'You are not assigned to this examination.');
  }
  return assigned;
}
