import crypto from 'node:crypto';
import type {
  AdminExamResultRow,
  AdminResultsSnapshot,
  AnswerPayload,
  DescriptiveGradingQueueSnapshot,
  DescriptiveQueueItem,
  ExamReleaseResult,
  ExamResultStatus,
  ExamSessionStatus,
  GradeDescriptiveResponseResult,
  QuestionCorrectAnswerConfig,
  QuestionRecord,
  QuestionType,
  StudentReleasedResultDetail,
  StudentReleasedResultQuestion,
  StudentResultSummaryItem,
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
import { sweepExpiredExamSessions } from './examEngine.ts';
import { scoreObjectiveAttempt } from './examScoring.ts';
import { DomainError, listAuditLogs } from './institution.ts';

export type GraderScope =
  | { role: 'admin'; profileId: string }
  | { role: 'teacher'; profileId: string; teacherId: string };

export function isExamResultsEffectivelyReleased(
  resultsReleased: number | boolean,
  resultReleaseAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (toBool(resultsReleased)) {
    return true;
  }
  if (!resultReleaseAt) {
    return false;
  }
  const releaseMs = Date.parse(resultReleaseAt);
  return !Number.isNaN(releaseMs) && nowMs >= releaseMs;
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and quotes fields cleanly per RFC-4180.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const raw =
    typeof value === 'object' ? JSON.stringify(value) : String(value);
  const formulaSafe = /^[\s]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = formulaSafe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildCsvDocument(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n') + '\r\n';
}

function roundMarks(value: number): number {
  return Math.round(value * 100) / 100;
}

async function loadQuestionRecordsForExamSession(
  db: DbExecutor,
  sessionId: string
): Promise<Array<{
  question: QuestionRecord;
  attemptMarks: number;
  displayOrder: number;
  optionOrderIds: string[];
}>> {
  const rows = await db.all<{
    display_order: number;
    option_order_json: unknown;
    attempt_marks: number;
    id: string;
    question_bank_id: string;
    question_type: QuestionType;
    topic: string;
    prompt: string;
    code_block: string | null;
    media_url: string | null;
    difficulty: 'easy' | 'medium' | 'hard';
    base_marks: number;
    negative_marks: number;
    shuffle_options: number | boolean;
    content_json: unknown;
    correct_answer_json: unknown;
    explanation: string | null;
    status: 'draft' | 'published' | 'archived';
    created_by: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT aq.display_order, aq.option_order_json, aq.marks AS attempt_marks,
            q.id, q.question_bank_id, q.question_type, q.topic, q.prompt, q.code_block,
            q.media_url, q.difficulty, q.marks AS base_marks, q.negative_marks,
            q.shuffle_options, q.content_json, q.correct_answer_json, q.explanation,
            q.status, q.created_by, q.created_at, q.updated_at
     FROM attempt_questions aq
     JOIN questions q ON q.id = aq.question_id
     WHERE aq.session_id = ?
     ORDER BY aq.display_order ASC`,
    sessionId
  );

  if (rows.length === 0) {
    return [];
  }

  const qIds = rows.map((r) => r.id);
  const placeholders = qIds.map(() => '?').join(', ');
  const optionRows = await db.all<{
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
    ...qIds
  );

  const optionsByQ = new Map<string, QuestionRecord['options']>();
  for (const o of optionRows) {
    const arr = optionsByQ.get(o.question_id) ?? [];
    arr.push({
      id: o.id,
      optionText: o.option_text,
      optionOrder: Number(o.option_order),
      isCorrect: toBool(o.is_correct),
    });
    optionsByQ.set(o.question_id, arr);
  }

  return rows.map((r) => ({
    displayOrder: Number(r.display_order),
    optionOrderIds: parseJsonCol<string[]>(r.option_order_json, []),
    attemptMarks: Number(r.attempt_marks),
    question: {
      id: r.id,
      questionBankId: r.question_bank_id,
      questionType: r.question_type,
      topic: r.topic,
      prompt: r.prompt,
      codeBlock: r.code_block,
      mediaUrl: r.media_url,
      difficulty: r.difficulty,
      marks: Number(r.base_marks),
      negativeMarks: Number(r.negative_marks),
      shuffleOptions: toBool(r.shuffle_options),
      content: parseJsonCol(r.content_json, {}),
      correctAnswer: parseJsonCol(r.correct_answer_json, {}),
      explanation: r.explanation,
      status: r.status,
      options: optionsByQ.get(r.id) ?? [],
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    },
  }));
}

async function loadAnswersMapForSession(db: DbExecutor, sessionId: string): Promise<Map<string, AnswerPayload>> {
  const rows = await db.all<{ question_id: string; answer_json: unknown }>(
    `SELECT question_id, answer_json FROM answers WHERE session_id = ?`,
    sessionId
  );

  const map = new Map<string, AnswerPayload>();
  for (const row of rows) {
    map.set(row.question_id, parseJsonCol<AnswerPayload>(row.answer_json, {}));
  }
  return map;
}

function computeSingleObjectiveQuestionMarks(
  q: QuestionRecord,
  attemptMarks: number,
  answer: AnswerPayload | undefined
): number {
  const maxMarks = Number(attemptMarks || q.marks);
  const penalty = Math.max(0, Number(q.negativeMarks || 0));
  const correctIds = new Set(
    q.correctAnswer.optionIds && q.correctAnswer.optionIds.length > 0
      ? q.correctAnswer.optionIds
      : q.options.filter((o) => o.isCorrect).map((o) => o.id)
  );

  if (q.questionType === 'mcq_single') {
    const selected = answer?.selectedOptionId?.trim();
    if (!selected) return 0;
    return correctIds.has(selected) ? roundMarks(maxMarks) : roundMarks(-penalty);
  }

  if (q.questionType === 'mcq_multi') {
    const selectedUnique = Array.from(
      new Set((answer?.selectedOptionIds ?? []).map((id) => id.trim()).filter(Boolean))
    );
    if (selectedUnique.length === 0) return 0;

    const scoringMode = q.content.multiSelectScoring ?? 'exact_match';
    if (scoringMode === 'exact_match') {
      const exactMatch =
        selectedUnique.length === correctIds.size &&
        selectedUnique.every((id) => correctIds.has(id));
      return exactMatch ? roundMarks(maxMarks) : roundMarks(-penalty);
    }

    const correctPicked = selectedUnique.filter((id) => correctIds.has(id)).length;
    const wrongPicked = selectedUnique.filter((id) => !correctIds.has(id)).length;
    const totalCorrect = Math.max(1, correctIds.size);
    if (wrongPicked === 0) {
      return roundMarks((correctPicked / totalCorrect) * maxMarks);
    }
    if (penalty > 0) {
      return roundMarks(-penalty);
    }
    const netRatio = Math.max(0, correctPicked / totalCorrect - wrongPicked / totalCorrect);
    return roundMarks(netRatio * maxMarks);
  }

  return 0;
}

export async function listDescriptiveGradingQueue(
  db: DbClient,
  scope: GraderScope,
  filters?: { examId?: string; status?: 'all' | 'pending' | 'graded'; search?: string }
): Promise<DescriptiveGradingQueueSnapshot> {
  await sweepExpiredExamSessions(db);

  if (scope.role === 'teacher' && filters?.examId && filters.examId !== 'all') {
    const assigned = await db.get(
      `SELECT id FROM teacher_exam_assignments WHERE teacher_id = ? AND exam_id = ?`,
      scope.teacherId,
      filters.examId
    );
    if (!assigned) {
      throw new DomainError(403, 'You are not assigned to review grading for this examination.');
    }
  }

  const clauses: string[] = [
    `q.question_type IN ('short_text', 'long_text')`,
    `es.status IN ('SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED')`,
  ];
  const params: SqlParam[] = [];

  if (scope.role === 'teacher') {
    clauses.push(
      `EXISTS (SELECT 1 FROM teacher_exam_assignments tea WHERE tea.exam_id = es.exam_id AND tea.teacher_id = ?)`
    );
    params.push(scope.teacherId);
  }

  if (filters?.examId && filters.examId !== 'all') {
    clauses.push(`es.exam_id = ?`);
    params.push(filters.examId);
  }

  const rows = await db.all<{
    session_id: string;
    question_id: string;
    display_order: number;
    attempt_marks: number;
    question_type: 'short_text' | 'long_text';
    prompt: string;
    topic: string;
    correct_answer_json: unknown;
    exam_id: string;
    session_status: ExamSessionStatus;
    submitted_at: string | null;
    exam_title: string;
    subject_name: string;
    subject_code: string | null;
    student_id: string;
    student_number: string;
    student_name: string;
    batch_name: string | null;
    answer_json: unknown;
    answer_saved_at: string | null;
    awarded_marks: number | null;
    feedback: string | null;
    graded_at: string | null;
    graded_by_name: string | null;
  }>(
    `SELECT aq.session_id, aq.question_id, aq.display_order, aq.marks AS attempt_marks,
            q.question_type, q.prompt, q.topic, q.correct_answer_json,
            es.exam_id, es.status AS session_status, es.submitted_at,
            e.title AS exam_title,
            s.name AS subject_name, s.code AS subject_code,
            st.id AS student_id, st.student_number,
            p.full_name AS student_name,
            b.name AS batch_name,
            a.answer_json, a.saved_at AS answer_saved_at,
            dg.awarded_marks, dg.feedback, dg.graded_at,
            gp.full_name AS graded_by_name
     FROM attempt_questions aq
     JOIN questions q ON q.id = aq.question_id
     JOIN exam_sessions es ON es.id = aq.session_id
     JOIN exams e ON e.id = es.exam_id
     JOIN subjects s ON s.id = e.subject_id
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     LEFT JOIN answers a ON a.session_id = aq.session_id AND a.question_id = aq.question_id
     LEFT JOIN descriptive_grades dg ON dg.session_id = aq.session_id AND dg.question_id = aq.question_id
     LEFT JOIN profiles gp ON gp.id = dg.graded_by
     WHERE ${clauses.join(' AND ')}
     ORDER BY
       CASE WHEN dg.id IS NULL THEN 0 ELSE 1 END ASC,
       es.submitted_at ASC,
       aq.display_order ASC`,
    ...params
  );

  const allItems: DescriptiveQueueItem[] = rows.map((r) => {
    const answerPayload = parseJsonCol<AnswerPayload>(r.answer_json, {});
    const correctCfg = parseJsonCol<QuestionCorrectAnswerConfig>(r.correct_answer_json, {});
    return {
      sessionId: r.session_id,
      examId: r.exam_id,
      examTitle: r.exam_title,
      subjectName: r.subject_name,
      subjectCode: r.subject_code,
      questionId: r.question_id,
      displayOrder: Number(r.display_order),
      questionType: r.question_type,
      prompt: r.prompt,
      topic: r.topic,
      maxMarks: Number(r.attempt_marks),
      referenceAnswer: correctCfg.referenceAnswer ?? null,
      gradingRubric: correctCfg.gradingRubric ?? null,
      studentId: r.student_id,
      studentName: r.student_name,
      studentNumber: r.student_number,
      batchName: r.batch_name,
      sessionStatus: r.session_status,
      submittedAt: r.submitted_at,
      answerText: typeof answerPayload.textAnswer === 'string' ? answerPayload.textAnswer : '',
      answerSavedAt: r.answer_saved_at,
      existingGrade:
        r.awarded_marks !== null && r.graded_at
          ? {
              awardedMarks: Number(r.awarded_marks),
              feedback: r.feedback ?? '',
              gradedByName: r.graded_by_name,
              gradedAt: r.graded_at,
            }
          : null,
    };
  });

  const pendingCount = allItems.filter((item) => item.existingGrade === null).length;
  const gradedCount = allItems.length - pendingCount;

  const searchTerm = filters?.search?.trim().toLowerCase() ?? '';
  const statusFilter = filters?.status ?? 'all';
  const filtered = allItems.filter((item) => {
    if (statusFilter === 'pending' && item.existingGrade !== null) return false;
    if (statusFilter === 'graded' && item.existingGrade === null) return false;
    if (!searchTerm) return true;
    return (
      item.studentName.toLowerCase().includes(searchTerm) ||
      item.studentNumber.toLowerCase().includes(searchTerm) ||
      (item.batchName ?? '').toLowerCase().includes(searchTerm) ||
      item.examTitle.toLowerCase().includes(searchTerm) ||
      item.prompt.toLowerCase().includes(searchTerm)
    );
  });

  return {
    pendingCount,
    gradedCount,
    totalCount: allItems.length,
    items: filtered,
  };
}

export async function gradeDescriptiveResponse(
  db: DbClient,
  scope: GraderScope,
  params: {
    sessionId: string;
    questionId: string;
    awardedMarks: number;
    feedback?: string;
  }
): Promise<GradeDescriptiveResponseResult> {
  await sweepExpiredExamSessions(db);

  const nowIso = new Date().toISOString();
  const feedback = (params.feedback ?? '').trim().slice(0, 2000);

  return withTransaction(db, async (tx) => {
    const sessionRow = await tx.get<{
      id: string;
      exam_id: string;
      student_id: string;
      status: ExamSessionStatus;
      passing_marks: number;
      max_exam_marks: number;
      exam_title: string;
    }>(
      `SELECT es.id, es.exam_id, es.student_id, es.status,
              e.passing_marks, e.total_marks AS max_exam_marks, e.title AS exam_title
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       WHERE es.id = ?`,
      params.sessionId
    );

    if (!sessionRow) {
      throw new DomainError(404, 'Exam session not found.');
    }

    if (scope.role === 'teacher') {
      const assigned = await tx.get(
        `SELECT id FROM teacher_exam_assignments WHERE teacher_id = ? AND exam_id = ?`,
        scope.teacherId,
        sessionRow.exam_id
      );
      if (!assigned) {
        throw new DomainError(403, 'You are not assigned to grade responses for this examination.');
      }
    }

    if (
      sessionRow.status !== 'SUBMITTED' &&
      sessionRow.status !== 'AUTO_SUBMITTED' &&
      sessionRow.status !== 'EXPIRED'
    ) {
      throw new DomainError(
        409,
        `Descriptive responses can only be graded after session submission (current status: ${sessionRow.status}).`
      );
    }

    const questionRow = await tx.get<{ max_marks: number; question_type: QuestionType }>(
      `SELECT aq.marks AS max_marks, q.question_type
       FROM attempt_questions aq
       JOIN questions q ON q.id = aq.question_id
       WHERE aq.session_id = ? AND aq.question_id = ?`,
      params.sessionId,
      params.questionId
    );

    if (!questionRow) {
      throw new DomainError(404, 'Question is not part of this examination attempt.');
    }
    if (questionRow.question_type !== 'short_text' && questionRow.question_type !== 'long_text') {
      throw new DomainError(400, 'Only short-text and long-text responses can be manually graded.');
    }

    const maxMarks = Number(questionRow.max_marks);
    const awarded = roundMarks(Number(params.awardedMarks));
    if (!Number.isFinite(awarded) || awarded < 0 || awarded > maxMarks) {
      throw new DomainError(
        400,
        `Awarded marks must be between 0 and ${maxMarks} for this question.`
      );
    }

    const gradeId = crypto.randomUUID();
    await tx.run(
      `INSERT INTO descriptive_grades (
         id, session_id, question_id, awarded_marks, feedback, graded_by, graded_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, question_id) DO UPDATE SET
         awarded_marks = excluded.awarded_marks,
         feedback = excluded.feedback,
         graded_by = excluded.graded_by,
         graded_at = excluded.graded_at,
         updated_at = excluded.updated_at`,
      gradeId,
      params.sessionId,
      params.questionId,
      awarded,
      feedback,
      scope.profileId,
      nowIso,
      nowIso
    );

    // Ensure exam_results row exists and recalculate objective + descriptive marks accurately
    let resultRow = await tx.get<{
      id: string;
      objective_marks: number;
      descriptive_marks: number | null;
      total_marks: number;
      result_status: ExamResultStatus;
      graded_at: string | null;
    }>(
      `SELECT id, objective_marks, descriptive_marks, total_marks, result_status, graded_at
       FROM exam_results
       WHERE session_id = ?`,
      params.sessionId
    );

    if (!resultRow) {
      const attemptQuestions = await loadQuestionRecordsForExamSession(tx, params.sessionId);
      const answersMap = await loadAnswersMapForSession(tx, params.sessionId);
      const objectiveBreakdown = scoreObjectiveAttempt({
        questions: attemptQuestions.map((entry) => ({
          question: entry.question,
          attemptMarks: entry.attemptMarks,
        })),
        answersByQuestionId: answersMap,
        passingMarks: Number(sessionRow.passing_marks),
      });
      const resId = crypto.randomUUID();
      await tx.run(
        `INSERT INTO exam_results (
           id, session_id, student_id, exam_id, objective_marks, descriptive_marks, total_marks, result_status, graded_at, released_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        resId,
        params.sessionId,
        sessionRow.student_id,
        sessionRow.exam_id,
        objectiveBreakdown.objectiveMarks,
        0,
        objectiveBreakdown.objectiveMarks,
        'pending_review'
      );
      resultRow = {
        id: resId,
        objective_marks: objectiveBreakdown.objectiveMarks,
        descriptive_marks: 0,
        total_marks: objectiveBreakdown.objectiveMarks,
        result_status: 'pending_review',
        graded_at: null,
      };
    }

    const totalDescRow = await tx.get<{ c: number }>(
      `SELECT COUNT(*) AS c
       FROM attempt_questions aq
       JOIN questions q ON q.id = aq.question_id
       WHERE aq.session_id = ? AND q.question_type IN ('short_text', 'long_text')`,
      params.sessionId
    );
    const totalDescriptiveQuestions = Number(totalDescRow?.c ?? 0);

    const gradedStats = await tx.get<{ graded_count: number; sum_marks: number }>(
      `SELECT COUNT(*) AS graded_count, COALESCE(SUM(awarded_marks), 0) AS sum_marks
       FROM descriptive_grades
       WHERE session_id = ?`,
      params.sessionId
    );

    const gradedCount = Number(gradedStats?.graded_count ?? 0);
    const pendingDescriptiveCount = Math.max(0, totalDescriptiveQuestions - gradedCount);
    const descriptiveMarksTotal = roundMarks(Number(gradedStats?.sum_marks ?? 0));
    const objectiveMarks = roundMarks(Number(resultRow.objective_marks ?? 0));
    const totalMarks = roundMarks(objectiveMarks + descriptiveMarksTotal);
    const passingMarks = Number(sessionRow.passing_marks);

    const nextResultStatus: ExamResultStatus =
      pendingDescriptiveCount > 0
        ? 'pending_review'
        : totalMarks >= passingMarks
          ? 'passed'
          : 'failed';
    const nextGradedAt = pendingDescriptiveCount > 0 ? null : nowIso;

    await tx.run(
      `UPDATE exam_results
       SET descriptive_marks = ?, total_marks = ?, result_status = ?, graded_at = ?
       WHERE session_id = ?`,
      descriptiveMarksTotal,
      totalMarks,
      nextResultStatus,
      nextGradedAt,
      params.sessionId
    );

    const graderProfile = await tx.get<{ full_name: string }>(
      `SELECT full_name FROM profiles WHERE id = ?`,
      scope.profileId
    );

    await writeAuditLog(tx, {
      actorProfileId: scope.profileId,
      action: scope.role === 'teacher' ? 'TEACHER_GRADE_DESCRIPTIVE' : 'ADMIN_GRADE_DESCRIPTIVE',
      entityType: 'exam_session',
      entityId: params.sessionId,
      metadata: {
        examId: sessionRow.exam_id,
        questionId: params.questionId,
        awardedMarks: awarded,
        maxMarks,
        descriptiveMarksTotal,
        totalMarks,
        resultStatus: nextResultStatus,
        pendingDescriptiveCount,
      },
    });

    return {
      sessionId: params.sessionId,
      questionId: params.questionId,
      awardedMarks: awarded,
      feedback,
      gradedAt: nowIso,
      gradedByName: graderProfile?.full_name ?? 'Staff Grader',
      objectiveMarks,
      descriptiveMarks: descriptiveMarksTotal,
      totalMarks,
      passingMarks,
      maxExamMarks: Number(sessionRow.max_exam_marks),
      resultStatus: nextResultStatus,
      pendingDescriptiveCount,
    };
  });
}

export async function updateExamResultRelease(
  db: DbClient,
  actorProfileId: string,
  examId: string,
  input: {
    released: boolean;
    showExplanations?: boolean;
    resultReleaseAt?: string | null;
  }
): Promise<ExamReleaseResult> {
  const nowIso = new Date().toISOString();

  return withTransaction(db, async (tx) => {
    const exam = await tx.get<{
      id: string;
      title: string;
      results_released: number | boolean;
      result_release_at: string | null;
      show_explanations: number | boolean;
    }>(
      `SELECT id, title, results_released, result_release_at, show_explanations
       FROM exams WHERE id = ?`,
      examId
    );

    if (!exam) {
      throw new DomainError(404, 'Examination not found.');
    }

    let nextReleaseAt = exam.result_release_at;
    if (input.resultReleaseAt !== undefined) {
      if (input.resultReleaseAt && input.resultReleaseAt.trim()) {
        const ms = Date.parse(input.resultReleaseAt);
        if (Number.isNaN(ms)) {
          throw new DomainError(400, 'Scheduled result release date must be valid.');
        }
        nextReleaseAt = new Date(ms).toISOString();
      } else {
        nextReleaseAt = null;
      }
    } else if (!input.released) {
      nextReleaseAt = null;
    }

    const nextShowExplanations =
      input.showExplanations !== undefined
        ? input.showExplanations
        : toBool(exam.show_explanations);

    await tx.run(
      `UPDATE exams
       SET results_released = ?,
           result_release_at = ?,
           show_explanations = ?,
           updated_at = ?
       WHERE id = ?`,
      tx.bool(input.released),
      nextReleaseAt,
      tx.bool(nextShowExplanations),
      nowIso,
      examId
    );

    const effectivelyReleased = isExamResultsEffectivelyReleased(
      input.released,
      nextReleaseAt,
      Date.now()
    );

    if (effectivelyReleased) {
      await tx.run(
        `UPDATE exam_results
         SET released_at = COALESCE(released_at, ?)
         WHERE exam_id = ?`,
        nowIso,
        examId
      );
    } else {
      await tx.run(
        `UPDATE exam_results
         SET released_at = NULL
         WHERE exam_id = ?`,
        examId
      );
    }

    const releasedCountRow = await tx.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM exam_results WHERE exam_id = ? AND released_at IS NOT NULL`,
      examId
    );
    const releasedCount = Number(releasedCountRow?.c ?? 0);

    await writeAuditLog(tx, {
      actorProfileId,
      action: input.released ? 'ADMIN_RESULTS_RELEASE' : 'ADMIN_RESULTS_WITHHOLD',
      entityType: 'exam',
      entityId: examId,
      metadata: {
        title: exam.title,
        resultsReleased: input.released,
        resultReleaseAt: nextReleaseAt,
        showExplanations: nextShowExplanations,
        releasedCount,
      },
    });

    return {
      examId,
      resultsReleased: input.released,
      resultReleaseAt: nextReleaseAt,
      showExplanations: nextShowExplanations,
      releasedCount,
    };
  });
}

export async function getAdminResultsSnapshot(
  db: DbClient,
  filters?: {
    examId?: string;
    resultStatus?: ExamResultStatus | 'all';
    search?: string;
  }
): Promise<AdminResultsSnapshot> {
  await sweepExpiredExamSessions(db);

  const clauses: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.examId && filters.examId !== 'all') {
    clauses.push(`er.exam_id = ?`);
    params.push(filters.examId);
  }
  if (filters?.resultStatus && filters.resultStatus !== 'all') {
    clauses.push(`er.result_status = ?`);
    params.push(filters.resultStatus);
  }
  if (filters?.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      `(LOWER(p.full_name) LIKE ? OR LOWER(st.student_number) LIKE ? OR LOWER(COALESCE(b.name, '')) LIKE ? OR LOWER(e.title) LIKE ?)`
    );
    params.push(q, q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<{
    result_id: string;
    session_id: string;
    exam_id: string;
    student_id: string;
    objective_marks: number;
    descriptive_marks: number | null;
    total_marks: number;
    result_status: ExamResultStatus;
    graded_at: string | null;
    released_at: string | null;
    exam_title: string;
    max_marks: number;
    passing_marks: number;
    results_released: number | boolean;
    result_release_at: string | null;
    show_explanations: number | boolean;
    subject_name: string;
    subject_code: string | null;
    student_number: string;
    student_name: string;
    batch_name: string | null;
    session_status: ExamSessionStatus;
    started_at: string | null;
    submitted_at: string | null;
    pending_descriptive_count: number;
    incident_count: number;
    penalty_incident_count: number;
  }>(
    `SELECT er.id AS result_id, er.session_id, er.exam_id, er.student_id,
            er.objective_marks, er.descriptive_marks, er.total_marks,
            er.result_status, er.graded_at, er.released_at,
            e.title AS exam_title, e.total_marks AS max_marks, e.passing_marks,
            e.results_released, e.result_release_at, e.show_explanations,
            s.name AS subject_name, s.code AS subject_code,
            st.student_number, p.full_name AS student_name, b.name AS batch_name,
            es.status AS session_status, es.started_at, es.submitted_at,
            (
              SELECT COUNT(*) FROM attempt_questions aq
              JOIN questions q ON q.id = aq.question_id
              LEFT JOIN descriptive_grades dg ON dg.session_id = aq.session_id AND dg.question_id = aq.question_id
              WHERE aq.session_id = er.session_id
                AND q.question_type IN ('short_text', 'long_text')
                AND dg.id IS NULL
            ) AS pending_descriptive_count,
            (SELECT COUNT(*) FROM incidents inc WHERE inc.session_id = er.session_id) AS incident_count,
            (SELECT COUNT(*) FROM incidents inc WHERE inc.session_id = er.session_id AND inc.event_type IN ('FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR')) AS penalty_incident_count
     FROM exam_results er
     JOIN exam_sessions es ON es.id = er.session_id
     JOIN exams e ON e.id = er.exam_id
     JOIN subjects s ON s.id = e.subject_id
     JOIN students st ON st.id = er.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     ${whereSql}
     ORDER BY COALESCE(es.submitted_at, es.updated_at) DESC, p.full_name ASC`,
    ...params
  );

  const nowMs = Date.now();
  const items: AdminExamResultRow[] = rows.map((r) => {
    const effectivelyReleased = isExamResultsEffectivelyReleased(
      r.results_released,
      r.result_release_at,
      nowMs
    );
    return {
      resultId: r.result_id,
      sessionId: r.session_id,
      examId: r.exam_id,
      examTitle: r.exam_title,
      subjectName: r.subject_name,
      subjectCode: r.subject_code,
      studentId: r.student_id,
      studentName: r.student_name,
      studentNumber: r.student_number,
      batchName: r.batch_name,
      sessionStatus: r.session_status,
      objectiveMarks: roundMarks(Number(r.objective_marks)),
      descriptiveMarks: r.descriptive_marks !== null ? roundMarks(Number(r.descriptive_marks)) : null,
      totalMarks: roundMarks(Number(r.total_marks)),
      maxMarks: Number(r.max_marks),
      passingMarks: Number(r.passing_marks),
      resultStatus: r.result_status,
      pendingDescriptiveCount: Number(r.pending_descriptive_count ?? 0),
      incidentCount: Number(r.incident_count ?? 0),
      penaltyIncidentCount: Number(r.penalty_incident_count ?? 0),
      startedAt: r.started_at,
      submittedAt: r.submitted_at,
      gradedAt: r.graded_at,
      releasedAt: r.released_at ?? (effectivelyReleased ? r.result_release_at : null),
      effectivelyReleased,
      showExplanations: toBool(r.show_explanations),
    };
  });

  const totalResults = items.length;
  const pendingReviewCount = items.filter((i) => i.resultStatus === 'pending_review').length;
  const passedCount = items.filter((i) => i.resultStatus === 'passed').length;
  const failedCount = items.filter((i) => i.resultStatus === 'failed').length;
  const releasedResultsCount = items.filter((i) => i.effectivelyReleased).length;
  const averageTotalMarks =
    totalResults > 0
      ? roundMarks(items.reduce((acc, i) => acc + i.totalMarks, 0) / totalResults)
      : 0;

  return {
    summary: {
      totalResults,
      pendingReviewCount,
      passedCount,
      failedCount,
      averageTotalMarks,
      releasedResultsCount,
    },
    items,
  };
}

export async function exportResultsCsv(
  db: DbClient,
  actorProfileId: string,
  filters?: { examId?: string; resultStatus?: ExamResultStatus | 'all'; search?: string }
): Promise<string> {
  const snapshot = await getAdminResultsSnapshot(db, filters);
  const headers = [
    'Result ID',
    'Session ID',
    'Exam Title',
    'Subject Code',
    'Subject Name',
    'Student Name',
    'Student Number',
    'Batch',
    'Session Status',
    'Objective Marks',
    'Descriptive Marks',
    'Total Marks',
    'Exam Max Marks',
    'Passing Marks',
    'Result Status',
    'Pending Descriptive Count',
    'Total Incidents',
    'Penalty Incidents',
    'Submitted At',
    'Graded At',
    'Released',
  ];

  const rows = snapshot.items.map((row) => [
    row.resultId,
    row.sessionId,
    row.examTitle,
    row.subjectCode ?? '',
    row.subjectName,
    row.studentName,
    row.studentNumber,
    row.batchName ?? '',
    row.sessionStatus,
    row.objectiveMarks,
    row.descriptiveMarks === null ? '' : row.descriptiveMarks,
    row.totalMarks,
    row.maxMarks,
    row.passingMarks,
    row.resultStatus,
    row.pendingDescriptiveCount,
    row.incidentCount,
    row.penaltyIncidentCount,
    row.submittedAt ?? '',
    row.gradedAt ?? '',
    row.effectivelyReleased ? 'YES' : 'NO',
  ]);

  await writeAuditLog(db, {
    actorProfileId,
    action: 'ADMIN_EXPORT_RESULTS_CSV',
    entityType: 'report',
    entityId: filters?.examId ?? 'all',
    metadata: { rowCount: rows.length },
  });

  return buildCsvDocument(headers, rows);
}

export async function exportIncidentsCsv(
  db: DbClient,
  actorProfileId: string,
  filters?: { examId?: string }
): Promise<string> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (filters?.examId && filters.examId !== 'all') {
    clauses.push(`inc.exam_id = ?`);
    params.push(filters.examId);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const rows = await db.all<{
    id: string;
    server_recorded_at: string;
    exam_title: string;
    student_name: string;
    student_number: string;
    event_type: string;
    severity: string;
    review_status: string;
    reviewed_by_name: string | null;
    reviewed_at: string | null;
    review_note: string | null;
  }>(
    `SELECT inc.id, inc.server_recorded_at, e.title AS exam_title,
            p.full_name AS student_name, st.student_number,
            inc.event_type, inc.severity, inc.review_status,
            rp.full_name AS reviewed_by_name, inc.reviewed_at, inc.review_note
     FROM incidents inc
     JOIN exams e ON e.id = inc.exam_id
     JOIN students st ON st.id = inc.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN profiles rp ON rp.id = inc.reviewed_by
     ${whereSql}
     ORDER BY inc.server_recorded_at DESC`,
    ...params
  );

  const headers = [
    'Incident ID',
    'Recorded At',
    'Exam Title',
    'Student Name',
    'Student Number',
    'Event Type',
    'Severity',
    'Review Status',
    'Reviewed By',
    'Reviewed At',
    'Review Note',
  ];

  const csvRows = rows.map((r) => [
    r.id,
    r.server_recorded_at,
    r.exam_title,
    r.student_name,
    r.student_number,
    r.event_type,
    r.severity,
    r.review_status,
    r.reviewed_by_name ?? '',
    r.reviewed_at ?? '',
    r.review_note ?? '',
  ]);

  await writeAuditLog(db, {
    actorProfileId,
    action: 'ADMIN_EXPORT_INCIDENTS_CSV',
    entityType: 'report',
    entityId: filters?.examId ?? 'all',
    metadata: { rowCount: csvRows.length },
  });

  return buildCsvDocument(headers, csvRows);
}

export async function exportAuditLogsCsv(
  db: DbClient,
  actorProfileId: string,
  filters?: { action?: string; search?: string }
): Promise<string> {
  const logs = await listAuditLogs(db, {
    action: filters?.action,
    search: filters?.search,
    limit: 500,
  });

  const headers = [
    'Audit ID',
    'Created At',
    'Actor Name',
    'Actor Role',
    'Actor Email',
    'Action',
    'Entity Type',
    'Entity ID',
    'Metadata',
  ];

  const csvRows = logs.map((l) => [
    l.id,
    l.createdAt,
    l.actorName ?? 'System',
    l.actorRole ?? '',
    l.actorEmail ?? '',
    l.action,
    l.entityType,
    l.entityId,
    JSON.stringify(l.metadata),
  ]);

  await writeAuditLog(db, {
    actorProfileId,
    action: 'ADMIN_EXPORT_AUDIT_LOGS_CSV',
    entityType: 'report',
    entityId: filters?.action ?? 'all',
    metadata: { rowCount: csvRows.length },
  });

  return buildCsvDocument(headers, csvRows);
}

// --- Student Results (Strictly Scoped & Release-Gated) ---

export async function listStudentResults(
  db: DbClient,
  studentId: string
): Promise<StudentResultSummaryItem[]> {
  await sweepExpiredExamSessions(db);

  const rows = await db.all<{
    session_id: string;
    exam_id: string;
    session_status: ExamSessionStatus;
    submitted_at: string | null;
    exam_title: string;
    max_marks: number;
    passing_marks: number;
    results_released: number | boolean;
    result_release_at: string | null;
    show_explanations: number | boolean;
    subject_name: string;
    subject_code: string | null;
    objective_marks: number | null;
    descriptive_marks: number | null;
    total_marks: number | null;
    result_status: ExamResultStatus | null;
    released_at: string | null;
  }>(
    `SELECT es.id AS session_id, es.exam_id, es.status AS session_status, es.submitted_at,
            e.title AS exam_title, e.total_marks AS max_marks, e.passing_marks,
            e.results_released, e.result_release_at, e.show_explanations,
            s.name AS subject_name, s.code AS subject_code,
            er.objective_marks, er.descriptive_marks, er.total_marks, er.result_status, er.released_at
     FROM exam_sessions es
     JOIN exams e ON e.id = es.exam_id
     JOIN subjects s ON s.id = e.subject_id
     LEFT JOIN exam_results er ON er.session_id = es.id
     WHERE es.student_id = ?
       AND es.status IN ('SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED')
     ORDER BY COALESCE(es.submitted_at, es.updated_at) DESC`,
    studentId
  );

  const nowMs = Date.now();
  return rows.map((r) => {
    const released = isExamResultsEffectivelyReleased(
      r.results_released,
      r.result_release_at,
      nowMs
    );

    if (!released) {
      // Security & isolation invariant: never return scores or pass/fail before official release
      return {
        sessionId: r.session_id,
        examId: r.exam_id,
        examTitle: r.exam_title,
        subjectName: r.subject_name,
        subjectCode: r.subject_code,
        sessionStatus: r.session_status,
        submittedAt: r.submitted_at,
        resultsReleased: false,
        resultReleaseAt: r.result_release_at,
        showExplanations: false,
        objectiveMarks: null,
        descriptiveMarks: null,
        totalMarks: null,
        maxMarks: Number(r.max_marks),
        passingMarks: Number(r.passing_marks),
        resultStatus: 'unreleased',
        releasedAt: null,
      };
    }

    return {
      sessionId: r.session_id,
      examId: r.exam_id,
      examTitle: r.exam_title,
      subjectName: r.subject_name,
      subjectCode: r.subject_code,
      sessionStatus: r.session_status,
      submittedAt: r.submitted_at,
      resultsReleased: true,
      resultReleaseAt: r.result_release_at,
      showExplanations: toBool(r.show_explanations),
      objectiveMarks: r.objective_marks !== null ? roundMarks(Number(r.objective_marks)) : 0,
      descriptiveMarks: r.descriptive_marks !== null ? roundMarks(Number(r.descriptive_marks)) : null,
      totalMarks: r.total_marks !== null ? roundMarks(Number(r.total_marks)) : 0,
      maxMarks: Number(r.max_marks),
      passingMarks: Number(r.passing_marks),
      resultStatus: r.result_status ?? 'pending_review',
      releasedAt: r.released_at ?? r.result_release_at,
    };
  });
}

export async function getStudentReleasedResultDetail(
  db: DbClient,
  studentId: string,
  sessionId: string
): Promise<StudentReleasedResultDetail> {
  await sweepExpiredExamSessions(db);

  const row = await db.get<{
    session_id: string;
    exam_id: string;
    student_id: string;
    session_status: ExamSessionStatus;
    submitted_at: string | null;
    exam_title: string;
    max_marks: number;
    passing_marks: number;
    results_released: number | boolean;
    result_release_at: string | null;
    show_explanations: number | boolean;
    subject_name: string;
    subject_code: string | null;
    objective_marks: number | null;
    descriptive_marks: number | null;
    total_marks: number | null;
    result_status: ExamResultStatus | null;
    released_at: string | null;
  }>(
    `SELECT es.id AS session_id, es.exam_id, es.student_id, es.status AS session_status, es.submitted_at,
            e.title AS exam_title, e.total_marks AS max_marks, e.passing_marks,
            e.results_released, e.result_release_at, e.show_explanations,
            s.name AS subject_name, s.code AS subject_code,
            er.objective_marks, er.descriptive_marks, er.total_marks, er.result_status, er.released_at
     FROM exam_sessions es
     JOIN exams e ON e.id = es.exam_id
     JOIN subjects s ON s.id = e.subject_id
     LEFT JOIN exam_results er ON er.session_id = es.id
     WHERE es.id = ?`,
    sessionId
  );

  if (!row) {
    throw new DomainError(404, 'Examination session not found.');
  }
  if (row.student_id !== studentId) {
    throw new DomainError(403, 'You are not allowed to view results for another student.');
  }
  if (
    row.session_status !== 'SUBMITTED' &&
    row.session_status !== 'AUTO_SUBMITTED' &&
    row.session_status !== 'EXPIRED'
  ) {
    throw new DomainError(409, 'Results are only available after the examination is submitted.');
  }
  if (!isExamResultsEffectivelyReleased(row.results_released, row.result_release_at)) {
    throw new DomainError(403, 'Results for this examination have not been released yet.');
  }

  const showExplanations = toBool(row.show_explanations);
  const attemptEntries = await loadQuestionRecordsForExamSession(db, sessionId);
  const answersMap = await loadAnswersMapForSession(db, sessionId);

  const descGradeRows = await db.all<{ question_id: string; awarded_marks: number; feedback: string }>(
    `SELECT question_id, awarded_marks, feedback
     FROM descriptive_grades
     WHERE session_id = ?`,
    sessionId
  );
  const descGradeMap = new Map(
    descGradeRows.map((g) => [g.question_id, { awardedMarks: Number(g.awarded_marks), feedback: g.feedback }])
  );

  const questions: StudentReleasedResultQuestion[] = attemptEntries.map((entry) => {
    const q = entry.question;
    const ans = answersMap.get(q.id);
    const optionMap = new Map(q.options.map((o) => [o.id, o]));

    let studentAnswerText = 'No answer submitted';
    if (q.questionType === 'mcq_single') {
      if (ans?.selectedOptionId) {
        studentAnswerText = optionMap.get(ans.selectedOptionId)?.optionText ?? 'Selected option';
      }
    } else if (q.questionType === 'mcq_multi') {
      const selected = (ans?.selectedOptionIds ?? [])
        .map((id) => optionMap.get(id)?.optionText)
        .filter((t): t is string => Boolean(t));
      if (selected.length > 0) {
        studentAnswerText = selected.join('; ');
      }
    } else if (ans?.textAnswer && ans.textAnswer.trim()) {
      studentAnswerText = ans.textAnswer;
    }

    const dg = descGradeMap.get(q.id);
    const isDescriptive = q.questionType === 'short_text' || q.questionType === 'long_text';
    const awardedMarks = isDescriptive
      ? (dg?.awardedMarks ?? null)
      : computeSingleObjectiveQuestionMarks(q, entry.attemptMarks, ans);

    let correctAnswerSummary: string | null = null;
    if (showExplanations) {
      if (q.questionType === 'mcq_single' || q.questionType === 'mcq_multi') {
        const correctIds = new Set(
          q.correctAnswer.optionIds && q.correctAnswer.optionIds.length > 0
            ? q.correctAnswer.optionIds
            : q.options.filter((o) => o.isCorrect).map((o) => o.id)
        );
        const correctLabels = q.options
          .filter((o) => correctIds.has(o.id))
          .map((o) => o.optionText);
        correctAnswerSummary = correctLabels.length > 0 ? correctLabels.join('; ') : null;
      } else {
        correctAnswerSummary = q.correctAnswer.referenceAnswer ?? q.correctAnswer.gradingRubric ?? null;
      }
    }

    return {
      questionId: q.id,
      displayOrder: entry.displayOrder,
      questionType: q.questionType,
      topic: q.topic,
      prompt: q.prompt,
      codeBlock: q.codeBlock,
      mediaUrl: q.mediaUrl,
      maxMarks: entry.attemptMarks,
      studentAnswerText,
      awardedMarks,
      graderFeedback: isDescriptive ? (dg?.feedback ?? null) : null,
      explanation: showExplanations ? (q.explanation ?? null) : null,
      correctAnswerSummary,
    };
  });

  return {
    sessionId: row.session_id,
    examId: row.exam_id,
    examTitle: row.exam_title,
    subjectName: row.subject_name,
    subjectCode: row.subject_code,
    sessionStatus: row.session_status,
    submittedAt: row.submitted_at,
    releasedAt: row.released_at ?? row.result_release_at,
    showExplanations,
    objectiveMarks: roundMarks(Number(row.objective_marks ?? 0)),
    descriptiveMarks: row.descriptive_marks !== null ? roundMarks(Number(row.descriptive_marks)) : null,
    totalMarks: roundMarks(Number(row.total_marks ?? 0)),
    maxMarks: Number(row.max_marks),
    passingMarks: Number(row.passing_marks),
    resultStatus: row.result_status ?? 'pending_review',
    questions,
  };
}
