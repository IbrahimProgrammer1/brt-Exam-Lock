import crypto from 'node:crypto';
import type {
  AnswerPayload,
  ExamSessionStatus,
  ExamStatus,
  QuestionRecord,
  SavedAnswerState,
  SaveAnswerResult,
  StudentExamAttemptState,
  SubmitExamResult,
  ViolationPolicy,
} from '../../shared/types.ts';
import { writeAuditLog } from '../db/audit.ts';
import {
  parseJsonCol,
  toBool,
  withTransaction,
  type DbClient,
  type DbExecutor,
} from '../db/client.ts';
import type { ExamWsHub } from '../ws.ts';
import { DomainError } from './institution.ts';
import { listQuestions, toStudentQuestionProjection } from './questionBank.ts';
import {
  computeAuthoritativeEndsAt,
  isAnswerNonEmpty,
  scoreObjectiveAttempt,
  selectAndOrderQuestionsForAttempt,
} from './examScoring.ts';

export class ExamEngineError extends DomainError {
  code: string;
  extra?: Record<string, unknown>;

  constructor(statusCode: number, message: string, code: string, extra?: Record<string, unknown>) {
    super(statusCode, message);
    this.code = code;
    this.extra = extra;
  }
}

interface SessionContextRow {
  session_id: string;
  exam_id: string;
  student_id: string;
  student_profile_id: string;
  student_is_active: number | boolean;
  status: ExamSessionStatus;
  started_at: string | null;
  ends_at: string | null;
  submitted_at: string | null;
  suspension_reason: string | null;
  terminated_at: string | null;
  termination_reason: string | null;
  resumed_at: string | null;
  created_at: string;
  exam_title: string;
  instructions: string;
  subject_name: string;
  subject_code: string | null;
  question_bank_id: string;
  duration_seconds: number;
  available_from: string;
  available_until: string;
  passing_marks: number;
  questions_to_select: number;
  randomize_questions: number | boolean;
  randomize_options: number | boolean;
  allow_previous_navigation: number | boolean;
  violation_policy_json: unknown;
  exam_status: ExamStatus;
}

interface AttemptQuestionRow {
  id: string;
  session_id: string;
  question_id: string;
  display_order: number;
  option_order_json: unknown;
  marks: number;
}

interface AnswerRow {
  question_id: string;
  answer_json: unknown;
  version: number;
  saved_at: string;
}

function parseViolationPolicy(raw: unknown): ViolationPolicy {
  const parsed = parseJsonCol<Partial<ViolationPolicy>>(raw, {});
  return {
    warningThreshold: Number.isInteger(parsed.warningThreshold) ? parsed.warningThreshold! : 1,
    suspendThreshold: Number.isInteger(parsed.suspendThreshold) ? parsed.suspendThreshold! : 2,
    requireFullscreen: parsed.requireFullscreen ?? true,
  };
}

async function loadSessionContextById(db: DbExecutor, sessionId: string): Promise<SessionContextRow> {
  const row = await db.get<SessionContextRow>(
    `SELECT es.id AS session_id, es.exam_id, es.student_id,
            st.profile_id AS student_profile_id, p.is_active AS student_is_active,
            es.status, es.started_at, es.ends_at, es.submitted_at,
            es.suspension_reason, es.terminated_at, es.termination_reason,
            es.resumed_at, es.created_at,
            e.title AS exam_title, e.instructions,
            s.name AS subject_name, s.code AS subject_code,
            e.question_bank_id, e.duration_seconds, e.available_from, e.available_until,
            e.passing_marks, e.questions_to_select,
            e.randomize_questions, e.randomize_options, e.allow_previous_navigation,
            e.violation_policy_json, e.status AS exam_status
     FROM exam_sessions es
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     JOIN exams e ON e.id = es.exam_id
     JOIN subjects s ON s.id = e.subject_id
     WHERE es.id = ?`,
    sessionId
  );

  if (!row) {
    throw new ExamEngineError(404, 'Examination session not found.', 'SESSION_NOT_FOUND');
  }
  return row;
}

async function loadQuestionMapForAttempt(
  db: DbExecutor,
  attemptRows: AttemptQuestionRow[]
): Promise<Map<string, QuestionRecord>> {
  if (attemptRows.length === 0) return new Map();

  const questionIds = attemptRows.map((r) => r.question_id);
  const placeholders = questionIds.map(() => '?').join(', ');

  const qRows = await db.all<{
    id: string;
    question_bank_id: string;
    question_type: QuestionRecord['questionType'];
    topic: string;
    prompt: string;
    code_block: string | null;
    media_url: string | null;
    difficulty: QuestionRecord['difficulty'];
    marks: number;
    negative_marks: number;
    shuffle_options: number | boolean;
    content_json: unknown;
    correct_answer_json: unknown;
    explanation: string | null;
    status: QuestionRecord['status'];
    created_by: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, question_bank_id, question_type, topic, prompt, code_block, media_url,
            difficulty, marks, negative_marks, shuffle_options, content_json,
            correct_answer_json, explanation, status, created_by, created_at, updated_at
     FROM questions
     WHERE id IN (${placeholders})`,
    ...questionIds
  );

  const optRows = await db.all<{
    id: string;
    question_id: string;
    option_text: string;
    option_order: number;
    is_correct: number | boolean;
  }>(
    `SELECT id, question_id, option_text, option_order, is_correct
     FROM question_options
     WHERE question_id IN (${placeholders})
     ORDER BY option_order ASC`,
    ...questionIds
  );

  const optsByQ = new Map<string, QuestionRecord['options']>();
  for (const opt of optRows) {
    const list = optsByQ.get(opt.question_id) ?? [];
    list.push({
      id: opt.id,
      optionText: opt.option_text,
      optionOrder: Number(opt.option_order),
      isCorrect: toBool(opt.is_correct),
    });
    optsByQ.set(opt.question_id, list);
  }

  const map = new Map<string, QuestionRecord>();
  for (const row of qRows) {
    map.set(row.id, {
      id: row.id,
      questionBankId: row.question_bank_id,
      questionType: row.question_type,
      topic: row.topic,
      prompt: row.prompt,
      codeBlock: row.code_block,
      mediaUrl: row.media_url,
      difficulty: row.difficulty,
      marks: Number(row.marks),
      negativeMarks: Number(row.negative_marks),
      shuffleOptions: toBool(row.shuffle_options),
      content: parseJsonCol(row.content_json, {}),
      correctAnswer: parseJsonCol(row.correct_answer_json, {}),
      explanation: row.explanation,
      status: row.status,
      options: optsByQ.get(row.id) ?? [],
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
  return map;
}

async function loadAttemptRows(db: DbExecutor, sessionId: string): Promise<AttemptQuestionRow[]> {
  return db.all<AttemptQuestionRow>(
    `SELECT id, session_id, question_id, display_order, option_order_json, marks
     FROM attempt_questions
     WHERE session_id = ?
     ORDER BY display_order ASC`,
    sessionId
  );
}

async function loadAnswersMap(db: DbExecutor, sessionId: string): Promise<Map<string, SavedAnswerState>> {
  const rows = await db.all<AnswerRow>(
    `SELECT question_id, answer_json, version, saved_at
     FROM answers
     WHERE session_id = ?`,
    sessionId
  );

  const map = new Map<string, SavedAnswerState>();
  for (const row of rows) {
    map.set(row.question_id, {
      questionId: row.question_id,
      answer: parseJsonCol<AnswerPayload>(row.answer_json, {}),
      version: Number(row.version),
      savedAt: row.saved_at,
    });
  }
  return map;
}

async function recordExamResultInTx(
  tx: DbExecutor,
  session: SessionContextRow,
  gradedAtIso: string | null
): Promise<{ answeredCount: number; totalQuestions: number }> {
  const attemptRows = await loadAttemptRows(tx, session.session_id);
  const questionMap = await loadQuestionMapForAttempt(tx, attemptRows);
  const savedAnswers = await loadAnswersMap(tx, session.session_id);

  const scoringInput = attemptRows
    .map((row) => {
      const q = questionMap.get(row.question_id);
      return q ? { question: q, attemptMarks: Number(row.marks) } : null;
    })
    .filter((item): item is { question: QuestionRecord; attemptMarks: number } => item !== null);

  const answersOnly = new Map<string, AnswerPayload>();
  for (const [qId, state] of savedAnswers.entries()) {
    answersOnly.set(qId, state.answer);
  }

  const breakdown = scoreObjectiveAttempt({
    questions: scoringInput,
    answersByQuestionId: answersOnly,
    passingMarks: Number(session.passing_marks),
  });

  const resultId = crypto.randomUUID();
  await tx.run(
    `INSERT INTO exam_results (
       id, session_id, student_id, exam_id,
       objective_marks, descriptive_marks, total_marks, result_status, graded_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO NOTHING`,
    resultId,
    session.session_id,
    session.student_id,
    session.exam_id,
    breakdown.objectiveMarks,
    breakdown.descriptiveMarks,
    breakdown.totalMarks,
    breakdown.resultStatus,
    breakdown.hasDescriptiveQuestions ? null : gradedAtIso
  );

  return {
    answeredCount: breakdown.answeredCount,
    totalQuestions: breakdown.totalQuestions,
  };
}

async function finalizeExpiredSessionInTx(
  tx: DbExecutor,
  ctx: SessionContextRow,
  actorProfileId: string | null,
  reason: 'deadline_passed' | 'sweep'
): Promise<boolean> {
  if (ctx.status !== 'IN_PROGRESS' || !ctx.ends_at) {
    return false;
  }
  const nowMs = Date.now();
  const endsMs = Date.parse(ctx.ends_at);
  if (Number.isNaN(endsMs) || nowMs <= endsMs) {
    return false;
  }

  const submittedAtIso = new Date(nowMs).toISOString();
  const update = await tx.run(
    `UPDATE exam_sessions
     SET status = 'AUTO_SUBMITTED', submitted_at = ?, updated_at = ?
     WHERE id = ? AND status = 'IN_PROGRESS'`,
    submittedAtIso,
    submittedAtIso,
    ctx.session_id
  );

  if (Number(update.changes) !== 1) {
    return false;
  }

  const counts = await recordExamResultInTx(tx, ctx, submittedAtIso);
  await writeAuditLog(tx, {
    actorProfileId,
    action: 'STUDENT_EXAM_AUTO_SUBMIT',
    entityType: 'exam_session',
    entityId: ctx.session_id,
    metadata: {
      examId: ctx.exam_id,
      studentId: ctx.student_id,
      reason,
      endsAt: ctx.ends_at,
      answeredCount: counts.answeredCount,
      totalQuestions: counts.totalQuestions,
    },
  });
  return true;
}

export async function notifySessionTransition(
  wsHub: ExamWsHub | undefined,
  ctx: {
    session_id: string;
    exam_id: string;
    student_id: string;
    student_profile_id: string;
  },
  status: ExamSessionStatus
): Promise<void> {
  if (!wsHub) return;
  const serverNow = new Date().toISOString();
  wsHub.notifyProfile(ctx.student_profile_id, {
    type: 'session:updated',
    sessionId: ctx.session_id,
    examId: ctx.exam_id,
    status,
    authorizedAt: null,
    authorizedByName: null,
    serverNow,
  });
  await wsHub.notifyExamTeachers(ctx.exam_id, {
    type: 'checkin:updated',
    examId: ctx.exam_id,
    sessionId: ctx.session_id,
    studentId: ctx.student_id,
    status,
    serverNow,
  });
}

export async function finalizeSessionIfExpired(
  db: DbClient,
  sessionId: string,
  actorProfileId: string | null,
  wsHub?: ExamWsHub
): Promise<boolean> {
  const outcome = await withTransaction(db, async (tx) => {
    const ctx = await loadSessionContextById(tx, sessionId);
    const changed = await finalizeExpiredSessionInTx(tx, ctx, actorProfileId, 'deadline_passed');
    return { changed, ctx };
  });
  if (outcome.changed) {
    await notifySessionTransition(wsHub, outcome.ctx, 'AUTO_SUBMITTED');
  }
  return outcome.changed;
}

export async function sweepExpiredExamSessions(db: DbClient, wsHub?: ExamWsHub): Promise<number> {
  const nowIso = new Date().toISOString();
  const expiredRows = await db.all<{ id: string }>(
    `SELECT id FROM exam_sessions
     WHERE status = 'IN_PROGRESS' AND ends_at IS NOT NULL AND ends_at < ?`,
    nowIso
  );

  let finalizedCount = 0;
  for (const row of expiredRows) {
    const outcome = await withTransaction(db, async (tx) => {
      const ctx = await loadSessionContextById(tx, row.id);
      const changed = await finalizeExpiredSessionInTx(tx, ctx, null, 'sweep');
      return { changed, ctx };
    });
    if (outcome.changed) {
      finalizedCount += 1;
      await notifySessionTransition(wsHub, outcome.ctx, 'AUTO_SUBMITTED');
    }
  }
  return finalizedCount;
}

async function buildStudentAttemptPayload(db: DbExecutor, sessionId: string): Promise<StudentExamAttemptState> {
  const ctx = await loadSessionContextById(db, sessionId);
  const attemptRows = await loadAttemptRows(db, sessionId);
  const questionMap = await loadQuestionMapForAttempt(db, attemptRows);
  const savedAnswers = await loadAnswersMap(db, sessionId);
  const policy = parseViolationPolicy(ctx.violation_policy_json);

  const questions = attemptRows.map((row) => {
    const q = questionMap.get(row.question_id);
    if (!q) {
      throw new ExamEngineError(500, 'Assigned question could not be loaded.', 'QUESTION_MISSING');
    }
    const orderedOptionIds = parseJsonCol<string[]>(row.option_order_json, []);
    const projected = toStudentQuestionProjection(q, orderedOptionIds);
    return {
      ...projected,
      marks: Number(row.marks),
    };
  });

  const answersRecord: Record<string, SavedAnswerState> = {};
  for (const [qId, state] of savedAnswers.entries()) {
    answersRecord[qId] = state;
  }

  const totalAttemptMarks = questions.reduce((sum, q) => sum + Number(q.marks), 0);
  const strikeCutoff = ctx.resumed_at ?? ctx.started_at ?? ctx.created_at;
  const activePenaltyRow = await db.get<{ c: number }>(
    `SELECT COUNT(*) AS c
     FROM incidents
     WHERE session_id = ?
       AND event_type IN ('FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR')
       AND server_recorded_at >= ?`,
    ctx.session_id,
    strikeCutoff
  );

  return {
    sessionId: ctx.session_id,
    examId: ctx.exam_id,
    examTitle: ctx.exam_title,
    subjectName: ctx.subject_name,
    subjectCode: ctx.subject_code,
    instructions: ctx.instructions,
    status: ctx.status,
    durationSeconds: Number(ctx.duration_seconds),
    startedAt: ctx.started_at ?? new Date().toISOString(),
    endsAt: ctx.ends_at ?? ctx.available_until,
    submittedAt: ctx.submitted_at,
    allowPreviousNavigation: toBool(ctx.allow_previous_navigation),
    requireFullscreen: policy.requireFullscreen,
    warningThreshold: policy.warningThreshold,
    suspendThreshold: policy.suspendThreshold,
    activePenaltyCount: Number(activePenaltyRow?.c ?? 0),
    suspensionReason: ctx.suspension_reason,
    terminationReason: ctx.termination_reason,
    passingMarks: Number(ctx.passing_marks),
    totalAttemptMarks,
    serverNow: new Date().toISOString(),
    questions,
    answers: answersRecord,
  };
}

export async function startStudentExam(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    examId: string;
  },
  wsHub?: ExamWsHub
): Promise<StudentExamAttemptState> {
  const student = await db.get<{ id: string; batch_id: string | null; is_active: number | boolean }>(
    `SELECT st.id, st.batch_id, p.is_active
     FROM students st
     JOIN profiles p ON p.id = st.profile_id
     WHERE st.id = ?`,
    params.studentId
  );

  if (!student || !toBool(student.is_active)) {
    throw new ExamEngineError(403, 'Student account is inactive or unavailable.', 'STUDENT_INACTIVE');
  }

  const result = await withTransaction(db, async (tx) => {
    const exam = await tx.get<{
      id: string;
      question_bank_id: string;
      duration_seconds: number;
      available_from: string;
      available_until: string;
      questions_to_select: number;
      randomize_questions: number | boolean;
      randomize_options: number | boolean;
      status: ExamStatus;
    }>(
      `SELECT id, question_bank_id, duration_seconds, available_from, available_until,
              questions_to_select, randomize_questions, randomize_options, status
       FROM exams
       WHERE id = ?`,
      params.examId
    );

    if (!exam || exam.status === 'draft' || exam.status === 'archived') {
      throw new ExamEngineError(404, 'Examination not found.', 'EXAM_NOT_FOUND');
    }

    const assigned = await tx.get(
      `SELECT 1 AS ok
       FROM exams e
       LEFT JOIN exam_student_assignments esa ON esa.exam_id = e.id AND esa.student_id = ?
       LEFT JOIN exam_batch_assignments eba ON eba.exam_id = e.id AND eba.batch_id = ?
       WHERE e.id = ? AND (esa.id IS NOT NULL OR eba.id IS NOT NULL)
       LIMIT 1`,
      student.id,
      student.batch_id ?? null,
      exam.id
    );

    if (!assigned) {
      throw new ExamEngineError(403, 'You are not assigned to this examination.', 'STUDENT_NOT_ELIGIBLE');
    }

    const sessionRow = await tx.get<{ id: string; status: ExamSessionStatus }>(
      `SELECT id, status
       FROM exam_sessions
       WHERE exam_id = ? AND student_id = ? AND status != 'CANCELLED'
       ORDER BY created_at DESC LIMIT 1`,
      exam.id,
      student.id
    );

    if (!sessionRow || sessionRow.status === 'PENDING_AUTHORIZATION') {
      throw new ExamEngineError(
        403,
        'Invigilator QR authorization is required before starting this examination.',
        'QR_AUTHORIZATION_REQUIRED'
      );
    }

    if (sessionRow.status === 'IN_PROGRESS') {
      const ctx = await loadSessionContextById(tx, sessionRow.id);
      const expired = await finalizeExpiredSessionInTx(tx, ctx, params.actorProfileId, 'deadline_passed');
      return {
        sessionId: sessionRow.id,
        transitionedTo: expired ? ('AUTO_SUBMITTED' as ExamSessionStatus) : null,
        ctx,
      };
    }

    if (sessionRow.status === 'SUBMITTED' || sessionRow.status === 'AUTO_SUBMITTED' || sessionRow.status === 'EXPIRED') {
      throw new ExamEngineError(
        409,
        'Your examination attempt has already been submitted.',
        'ATTEMPT_ALREADY_CLOSED'
      );
    }

    if (sessionRow.status === 'TERMINATED') {
      throw new ExamEngineError(
        409,
        'This attempt was closed because fullscreen mode was exited or the examination window was left. Ask your invigilator to scan a new QR code to start a new attempt.',
        'SESSION_TERMINATED'
      );
    }

    if (sessionRow.status === 'SUSPENDED' || sessionRow.status === 'RESUME_PENDING') {
      throw new ExamEngineError(
        409,
        'Your session is currently suspended pending invigilator review.',
        'SESSION_SUSPENDED'
      );
    }

    if (sessionRow.status !== 'AUTHORIZED') {
      throw new ExamEngineError(
        409,
        `Examination cannot be started from status ${sessionRow.status}.`,
        'INVALID_SESSION_STATE'
      );
    }

    if (exam.status !== 'active') {
      throw new ExamEngineError(409, 'This examination is not currently active.', 'EXAM_NOT_OPEN');
    }

    const nowMs = Date.now();
    const fromMs = Date.parse(exam.available_from);
    const untilMs = Date.parse(exam.available_until);
    if (nowMs < fromMs) {
      throw new ExamEngineError(
        409,
        'Your check-in is authorized. The examination can be started once the scheduled start time arrives.',
        'EXAM_WINDOW_NOT_STARTED'
      );
    }
    if (nowMs >= untilMs) {
      throw new ExamEngineError(409, 'The examination window has closed.', 'EXAM_WINDOW_CLOSED');
    }

    const published = await listQuestions(tx, exam.question_bank_id, { status: 'published' });
    if (published.length < Number(exam.questions_to_select)) {
      throw new ExamEngineError(
        409,
        'Not enough published questions are available in the question bank to start this examination.',
        'INSUFFICIENT_QUESTIONS'
      );
    }

    const existingAttemptRow = await tx.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM attempt_questions WHERE session_id = ?`,
      sessionRow.id
    );
    const existingAttemptCount = Number(existingAttemptRow?.c ?? 0);

    if (existingAttemptCount === 0) {
      const selections = selectAndOrderQuestionsForAttempt({
        publishedQuestions: published,
        questionsToSelect: Number(exam.questions_to_select),
        randomizeQuestions: toBool(exam.randomize_questions),
        randomizeOptions: toBool(exam.randomize_options),
      });

      for (const sel of selections) {
        await tx.run(
          `INSERT INTO attempt_questions (id, session_id, question_id, display_order, option_order_json, marks)
           VALUES (?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          sessionRow.id,
          sel.question.id,
          sel.displayOrder,
          JSON.stringify(sel.optionOrderIds),
          sel.marks
        );
      }
    }

    const startedAtIso = new Date(nowMs).toISOString();
    const endsAtIso = computeAuthoritativeEndsAt(nowMs, Number(exam.duration_seconds), exam.available_until);

    const updated = await tx.run(
      `UPDATE exam_sessions
       SET status = 'IN_PROGRESS',
           started_at = COALESCE(started_at, ?),
           ends_at = COALESCE(ends_at, ?),
           last_heartbeat_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'AUTHORIZED'`,
      startedAtIso,
      endsAtIso,
      startedAtIso,
      startedAtIso,
      sessionRow.id
    );

    if (Number(updated.changes) !== 1) {
      throw new ExamEngineError(409, 'Session state changed concurrently.', 'INVALID_SESSION_STATE');
    }

    await writeAuditLog(tx, {
      actorProfileId: params.actorProfileId,
      action: 'STUDENT_EXAM_START',
      entityType: 'exam_session',
      entityId: sessionRow.id,
      metadata: {
        examId: exam.id,
        studentId: student.id,
        startedAt: startedAtIso,
        endsAt: endsAtIso,
        questionCount: Number(exam.questions_to_select),
      },
    });

    const ctx = await loadSessionContextById(tx, sessionRow.id);
    return {
      sessionId: sessionRow.id,
      transitionedTo: 'IN_PROGRESS' as ExamSessionStatus,
      ctx,
    };
  });

  if (result.transitionedTo) {
    await notifySessionTransition(wsHub, result.ctx, result.transitionedTo);
  }

  return buildStudentAttemptPayload(db, result.sessionId);
}

export async function getStudentExamSession(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
  },
  wsHub?: ExamWsHub
): Promise<StudentExamAttemptState> {
  const outcome = await withTransaction(db, async (tx) => {
    const ctx = await loadSessionContextById(tx, params.sessionId);
    if (ctx.student_id !== params.studentId) {
      throw new ExamEngineError(403, 'You do not have permission to access this exam session.', 'FORBIDDEN_SESSION');
    }
    if (!toBool(ctx.student_is_active)) {
      throw new ExamEngineError(403, 'Student account is inactive.', 'STUDENT_INACTIVE');
    }
    if (ctx.status === 'PENDING_AUTHORIZATION' || ctx.status === 'AUTHORIZED') {
      throw new ExamEngineError(
        409,
        'Examination has not been started yet. Click Start Examination from check-in.',
        'SESSION_NOT_STARTED'
      );
    }
    const autoSubmitted = await finalizeExpiredSessionInTx(
      tx,
      ctx,
      params.actorProfileId,
      'deadline_passed'
    );
    return { autoSubmitted, ctx };
  });

  if (outcome.autoSubmitted) {
    await notifySessionTransition(wsHub, outcome.ctx, 'AUTO_SUBMITTED');
  }

  return buildStudentAttemptPayload(db, params.sessionId);
}

function normalizeValidatedAnswer(
  question: QuestionRecord,
  rawAnswer: AnswerPayload
): AnswerPayload {
  if (question.questionType === 'mcq_single') {
    const optId = rawAnswer.selectedOptionId;
    if (optId === undefined || optId === null || optId === '') {
      return { selectedOptionId: null };
    }
    const validIds = new Set(question.options.map((o) => o.id));
    if (!validIds.has(optId)) {
      throw new ExamEngineError(400, 'Selected option does not belong to this question.', 'INVALID_OPTION');
    }
    return { selectedOptionId: optId };
  }

  if (question.questionType === 'mcq_multi') {
    const list = Array.isArray(rawAnswer.selectedOptionIds) ? rawAnswer.selectedOptionIds : [];
    const validIds = new Set(question.options.map((o) => o.id));
    const unique = Array.from(new Set(list.map((id) => id.trim()).filter(Boolean)));
    for (const id of unique) {
      if (!validIds.has(id)) {
        throw new ExamEngineError(400, 'One or more selected options are invalid for this question.', 'INVALID_OPTION');
      }
    }
    return { selectedOptionIds: unique };
  }

  // short_text | long_text
  const text = typeof rawAnswer.textAnswer === 'string' ? rawAnswer.textAnswer : '';
  const maxLen = question.content.maxLength;
  if (maxLen && text.length > maxLen) {
    throw new ExamEngineError(
      400,
      `Answer exceeds maximum allowed length of ${maxLen} characters.`,
      'ANSWER_TOO_LONG'
    );
  }
  if (text.length > 50000) {
    throw new ExamEngineError(400, 'Answer text exceeds 50,000 characters.', 'ANSWER_TOO_LONG');
  }
  return { textAnswer: text };
}

export async function saveStudentAnswer(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
    questionId: string;
    answer: AnswerPayload;
    expectedVersion?: number;
  },
  wsHub?: ExamWsHub
): Promise<SaveAnswerResult> {
  const outcome = await withTransaction(
    db,
    async (tx): Promise<{ kind: 'expired'; ctx: SessionContextRow } | { kind: 'saved'; result: SaveAnswerResult }> => {
      const ctx = await loadSessionContextById(tx, params.sessionId);
      if (ctx.student_id !== params.studentId) {
        throw new ExamEngineError(403, 'You do not have permission to modify this exam session.', 'FORBIDDEN_SESSION');
      }
      if (!toBool(ctx.student_is_active)) {
        throw new ExamEngineError(403, 'Student account is inactive.', 'STUDENT_INACTIVE');
      }

      if (ctx.status === 'SUSPENDED' || ctx.status === 'RESUME_PENDING') {
        throw new ExamEngineError(
          409,
          'Your session is currently suspended. Saved answers are preserved, but edits are locked until an invigilator authorizes resume.',
          'SESSION_SUSPENDED'
        );
      }

      if (ctx.status === 'SUBMITTED' || ctx.status === 'AUTO_SUBMITTED' || ctx.status === 'EXPIRED' || ctx.status === 'CANCELLED' || ctx.status === 'TERMINATED') {
        throw new ExamEngineError(
          409,
          'This examination session is closed. Answers can no longer be modified.',
          'SESSION_CLOSED'
        );
      }

      if (ctx.status !== 'IN_PROGRESS') {
        throw new ExamEngineError(409, 'Examination session is not active.', 'INVALID_SESSION_STATE');
      }

      if (await finalizeExpiredSessionInTx(tx, ctx, params.actorProfileId, 'deadline_passed')) {
        return { kind: 'expired', ctx };
      }

      const attemptRow = await tx.get<{ id: string }>(
        `SELECT id FROM attempt_questions WHERE session_id = ? AND question_id = ?`,
        params.sessionId,
        params.questionId
      );

      if (!attemptRow) {
        throw new ExamEngineError(
          404,
          'Question does not belong to this examination attempt.',
          'QUESTION_NOT_IN_ATTEMPT'
        );
      }

      const qMap = await loadQuestionMapForAttempt(tx, [
        {
          id: attemptRow.id,
          session_id: params.sessionId,
          question_id: params.questionId,
          display_order: 1,
          option_order_json: '[]',
          marks: 1,
        },
      ]);
      const question = qMap.get(params.questionId);
      if (!question) {
        throw new ExamEngineError(404, 'Question not found.', 'QUESTION_MISSING');
      }

      const normalizedAnswer = normalizeValidatedAnswer(question, params.answer);
      const existing = await tx.get<{ id: string; version: number }>(
        `SELECT id, version FROM answers WHERE session_id = ? AND question_id = ?`,
        params.sessionId,
        params.questionId
      );

      if (
        existing &&
        params.expectedVersion !== undefined &&
        params.expectedVersion < Number(existing.version)
      ) {
        throw new ExamEngineError(
          409,
          'A newer saved version of this answer already exists on the server.',
          'STALE_VERSION',
          { currentVersion: Number(existing.version) }
        );
      }

      const nowIso = new Date().toISOString();
      const nextVersion = existing ? Number(existing.version) + 1 : 1;
      const serialized = JSON.stringify(normalizedAnswer);

      if (existing) {
        await tx.run(
          `UPDATE answers
           SET answer_json = ?, version = ?, saved_at = ?
           WHERE id = ?`,
          serialized,
          nextVersion,
          nowIso,
          existing.id
        );
      } else {
        await tx.run(
          `INSERT INTO answers (id, session_id, question_id, answer_json, version, saved_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          params.sessionId,
          params.questionId,
          serialized,
          nextVersion,
          nowIso
        );
      }

      await tx.run(
        `UPDATE exam_sessions
         SET last_heartbeat_at = ?, updated_at = ?
         WHERE id = ?`,
        nowIso,
        nowIso,
        params.sessionId
      );

      return {
        kind: 'saved',
        result: {
          sessionId: params.sessionId,
          questionId: params.questionId,
          answer: normalizedAnswer,
          version: nextVersion,
          savedAt: nowIso,
          serverNow: nowIso,
        },
      };
    }
  );

  if (outcome.kind === 'expired') {
    await notifySessionTransition(wsHub, outcome.ctx, 'AUTO_SUBMITTED');
    throw new ExamEngineError(
      409,
      'Examination deadline has passed and your attempt was automatically submitted.',
      'DEADLINE_PASSED'
    );
  }

  return outcome.result;
}

export async function submitStudentExam(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
  },
  wsHub?: ExamWsHub
): Promise<SubmitExamResult> {
  const outcome = await withTransaction(db, async (tx) => {
    const ctx = await loadSessionContextById(tx, params.sessionId);
    if (ctx.student_id !== params.studentId) {
      throw new ExamEngineError(403, 'You do not have permission to submit this exam session.', 'FORBIDDEN_SESSION');
    }
    if (!toBool(ctx.student_is_active)) {
      throw new ExamEngineError(403, 'Student account is inactive.', 'STUDENT_INACTIVE');
    }

    if (ctx.status === 'SUBMITTED' || ctx.status === 'AUTO_SUBMITTED' || ctx.status === 'EXPIRED') {
      const attemptRows = await loadAttemptRows(tx, ctx.session_id);
      const qMap = await loadQuestionMapForAttempt(tx, attemptRows);
      const answers = await loadAnswersMap(tx, ctx.session_id);
      let answeredCount = 0;
      for (const row of attemptRows) {
        const q = qMap.get(row.question_id);
        const saved = answers.get(row.question_id);
        if (q && isAnswerNonEmpty(q.questionType, saved?.answer)) {
          answeredCount += 1;
        }
      }
      return {
        alreadySubmitted: true,
        ctx,
        result: {
          sessionId: ctx.session_id,
          examId: ctx.exam_id,
          status: ctx.status as 'SUBMITTED' | 'AUTO_SUBMITTED' | 'EXPIRED',
          submittedAt: ctx.submitted_at ?? new Date().toISOString(),
          answeredCount,
          totalQuestions: attemptRows.length,
          serverNow: new Date().toISOString(),
        },
      };
    }

    if (ctx.status === 'TERMINATED') {
      throw new ExamEngineError(
        409,
        'This attempt was closed because the examination window lost fullscreen or visibility. Ask your invigilator to scan a new QR code to start a new attempt.',
        'SESSION_TERMINATED'
      );
    }

    if (ctx.status === 'SUSPENDED' || ctx.status === 'RESUME_PENDING') {
      throw new ExamEngineError(
        409,
        'Your session is currently suspended pending invigilator review and cannot be submitted directly.',
        'SESSION_SUSPENDED'
      );
    }

    if (ctx.status !== 'IN_PROGRESS') {
      throw new ExamEngineError(409, 'Examination session cannot be submitted before starting.', 'INVALID_SESSION_STATE');
    }

    const nowMs = Date.now();
    const endsMs = ctx.ends_at ? Date.parse(ctx.ends_at) : Number.POSITIVE_INFINITY;
    const finalStatus: 'SUBMITTED' | 'AUTO_SUBMITTED' = nowMs > endsMs ? 'AUTO_SUBMITTED' : 'SUBMITTED';
    const submittedAtIso = new Date(nowMs).toISOString();

    const update = await tx.run(
      `UPDATE exam_sessions
       SET status = ?, submitted_at = ?, updated_at = ?
       WHERE id = ? AND status = 'IN_PROGRESS'`,
      finalStatus,
      submittedAtIso,
      submittedAtIso,
      ctx.session_id
    );

    if (Number(update.changes) !== 1) {
      throw new ExamEngineError(409, 'Session status changed concurrently.', 'INVALID_SESSION_STATE');
    }

    const counts = await recordExamResultInTx(tx, ctx, submittedAtIso);

    await writeAuditLog(tx, {
      actorProfileId: params.actorProfileId,
      action: finalStatus === 'AUTO_SUBMITTED' ? 'STUDENT_EXAM_AUTO_SUBMIT' : 'STUDENT_EXAM_SUBMIT',
      entityType: 'exam_session',
      entityId: ctx.session_id,
      metadata: {
        examId: ctx.exam_id,
        studentId: ctx.student_id,
        answeredCount: counts.answeredCount,
        totalQuestions: counts.totalQuestions,
        submittedAt: submittedAtIso,
      },
    });

    return {
      alreadySubmitted: false,
      ctx,
      result: {
        sessionId: ctx.session_id,
        examId: ctx.exam_id,
        status: finalStatus,
        submittedAt: submittedAtIso,
        answeredCount: counts.answeredCount,
        totalQuestions: counts.totalQuestions,
        serverNow: submittedAtIso,
      },
    };
  });

  if (!outcome.alreadySubmitted) {
    await notifySessionTransition(wsHub, outcome.ctx, outcome.result.status);
  }

  return outcome.result;
}
