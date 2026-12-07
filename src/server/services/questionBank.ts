import crypto from 'node:crypto';
import type {
  BulkQuestionImportResult,
  MultiSelectScoring,
  QuestionBankRecord,
  QuestionContentConfig,
  QuestionCorrectAnswerConfig,
  QuestionDifficulty,
  QuestionOptionRecord,
  QuestionRecord,
  QuestionStatus,
  QuestionType,
  StudentQuestionPayload,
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

interface QuestionBankRow {
  id: string;
  name: string;
  subject_id: string;
  subject_name: string;
  subject_code: string | null;
  description: string;
  created_by: string | null;
  total_questions: number;
  draft_count: number;
  published_count: number;
  archived_count: number;
  created_at: string;
  updated_at: string;
}

interface QuestionRow {
  id: string;
  question_bank_id: string;
  question_type: QuestionType;
  topic: string;
  prompt: string;
  code_block: string | null;
  media_url: string | null;
  difficulty: QuestionDifficulty;
  marks: number;
  negative_marks: number;
  shuffle_options: number | boolean;
  content_json: unknown;
  correct_answer_json: unknown;
  explanation: string | null;
  status: QuestionStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface QuestionOptionRow {
  id: string;
  question_id: string;
  option_text: string;
  option_order: number;
  is_correct: number | boolean;
}

export interface QuestionOptionInput {
  id?: string;
  optionText: string;
  isCorrect: boolean;
}

export interface QuestionInput {
  questionType: QuestionType;
  topic?: string;
  prompt: string;
  codeBlock?: string | null;
  mediaUrl?: string | null;
  difficulty?: QuestionDifficulty;
  marks: number;
  negativeMarks?: number;
  shuffleOptions?: boolean;
  multiSelectScoring?: MultiSelectScoring;
  maxLength?: number | null;
  referenceAnswer?: string | null;
  caseSensitive?: boolean;
  gradingRubric?: string | null;
  explanation?: string | null;
  status?: QuestionStatus;
  options?: QuestionOptionInput[];
}

export function validateSafeMediaUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Reject protocol-relative external URLs and dangerous schemes
  if (trimmed.startsWith('//')) {
    throw new DomainError(400, 'Media URL cannot use a protocol-relative "//" prefix.');
  }
  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DomainError(400, 'Media URL must be a valid https://, http://, or relative "/" path.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new DomainError(400, 'Media URL scheme must be https:, http:, or a relative "/" path.');
  }
  return parsed.toString();
}

function mapQuestionBankRow(r: QuestionBankRow): QuestionBankRecord {
  return {
    id: r.id,
    name: r.name,
    subjectId: r.subject_id,
    subjectName: r.subject_name,
    subjectCode: r.subject_code,
    description: r.description,
    createdBy: r.created_by,
    totalQuestions: Number(r.total_questions ?? 0),
    draftCount: Number(r.draft_count ?? 0),
    publishedCount: Number(r.published_count ?? 0),
    archivedCount: Number(r.archived_count ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapQuestionRow(row: QuestionRow, optionRows: QuestionOptionRow[]): QuestionRecord {
  const options: QuestionOptionRecord[] = optionRows
    .slice()
    .sort((a, b) => a.option_order - b.option_order)
    .map((o) => ({
      id: o.id,
      optionText: o.option_text,
      optionOrder: o.option_order,
      isCorrect: toBool(o.is_correct),
    }));

  return {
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
    content: parseJsonCol<QuestionContentConfig>(row.content_json, {}),
    correctAnswer: parseJsonCol<QuestionCorrectAnswerConfig>(row.correct_answer_json, {}),
    explanation: row.explanation,
    status: row.status,
    options,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Strict server-side projection for student-facing payloads.
 * Explicitly whitelists safe fields so correct answers, option keys,
 * reference answers, rubrics, and post-exam explanations can never leak.
 */
export function toStudentQuestionProjection(
  question: QuestionRecord,
  orderedOptionIds?: string[]
): StudentQuestionPayload {
  const optionMap = new Map(question.options.map((opt) => [opt.id, opt]));
  let orderedOptions: QuestionOptionRecord[];

  if (orderedOptionIds && orderedOptionIds.length > 0) {
    const picked: QuestionOptionRecord[] = [];
    const seen = new Set<string>();
    for (const id of orderedOptionIds) {
      const found = optionMap.get(id);
      if (found && !seen.has(id)) {
        picked.push(found);
        seen.add(id);
      }
    }
    for (const opt of question.options) {
      if (!seen.has(opt.id)) {
        picked.push(opt);
      }
    }
    orderedOptions = picked;
  } else {
    orderedOptions = question.options.slice().sort((a, b) => a.optionOrder - b.optionOrder);
  }

  return {
    id: question.id,
    questionType: question.questionType,
    topic: question.topic,
    prompt: question.prompt,
    codeBlock: question.codeBlock,
    mediaUrl: question.mediaUrl,
    marks: question.marks,
    negativeMarks: question.negativeMarks,
    ...(question.questionType === 'mcq_multi'
      ? { multiSelectScoring: question.content.multiSelectScoring ?? 'exact_match' }
      : {}),
    ...(question.questionType === 'short_text' || question.questionType === 'long_text'
      ? { maxLength: question.content.maxLength ?? null }
      : {}),
    options: orderedOptions.map((opt, idx) => ({
      id: opt.id,
      optionText: opt.optionText,
      displayOrder: idx + 1,
    })),
  };
}

function validateNormalizedQuestionInput(input: QuestionInput): {
  questionType: QuestionType;
  topic: string;
  prompt: string;
  codeBlock: string | null;
  mediaUrl: string | null;
  difficulty: QuestionDifficulty;
  marks: number;
  negativeMarks: number;
  shuffleOptions: boolean;
  content: QuestionContentConfig;
  explanation: string | null;
  status: QuestionStatus;
  options: Array<{ id?: string; optionText: string; isCorrect: boolean }>;
  referenceAnswer: string | null;
  caseSensitive: boolean;
  gradingRubric: string | null;
} {
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new DomainError(400, 'Question prompt is required.');
  }

  if (!Number.isFinite(input.marks) || input.marks <= 0) {
    throw new DomainError(400, 'Question marks must be a positive number.');
  }

  const negativeMarks = input.negativeMarks ?? 0;
  if (!Number.isFinite(negativeMarks) || negativeMarks < 0) {
    throw new DomainError(400, 'Negative marks must be zero or greater.');
  }

  const mediaUrl = validateSafeMediaUrl(input.mediaUrl);
  const codeBlock = input.codeBlock?.trim() ? input.codeBlock : null;
  const explanation = input.explanation?.trim() ? input.explanation.trim() : null;
  const topic = (input.topic ?? '').trim();
  const difficulty: QuestionDifficulty = input.difficulty ?? 'medium';
  const status: QuestionStatus = input.status ?? 'draft';

  let normalizedOptions: Array<{ id?: string; optionText: string; isCorrect: boolean }> = [];
  const content: QuestionContentConfig = {};

  if (input.questionType === 'mcq_single' || input.questionType === 'mcq_multi') {
    const rawOptions = input.options ?? [];
    if (rawOptions.length < 2 || rawOptions.length > 10) {
      throw new DomainError(400, 'Multiple-choice questions require between 2 and 10 options.');
    }
    normalizedOptions = rawOptions.map((opt, idx) => {
      const text = opt.optionText.trim();
      if (!text) {
        throw new DomainError(400, `Option ${idx + 1} text cannot be empty.`);
      }
      return {
        id: opt.id,
        optionText: text,
        isCorrect: Boolean(opt.isCorrect),
      };
    });

    const correctCount = normalizedOptions.filter((o) => o.isCorrect).length;
    if (input.questionType === 'mcq_single' && correctCount !== 1) {
      throw new DomainError(400, 'Single-answer MCQ must have exactly 1 correct option.');
    }
    if (input.questionType === 'mcq_multi' && correctCount < 1) {
      throw new DomainError(400, 'Multi-select MCQ must have at least 1 correct option.');
    }

    if (input.questionType === 'mcq_multi') {
      content.multiSelectScoring = input.multiSelectScoring ?? 'exact_match';
    }
  } else {
    if (input.maxLength !== undefined && input.maxLength !== null) {
      if (!Number.isInteger(input.maxLength) || input.maxLength < 10 || input.maxLength > 50000) {
        throw new DomainError(400, 'Maximum answer length must be an integer between 10 and 50,000.');
      }
      content.maxLength = input.maxLength;
    } else {
      content.maxLength = null;
    }
  }

  const referenceAnswer =
    input.questionType === 'short_text' && input.referenceAnswer?.trim()
      ? input.referenceAnswer.trim()
      : null;
  const caseSensitive = input.questionType === 'short_text' ? Boolean(input.caseSensitive) : false;
  const gradingRubric =
    input.questionType === 'long_text' && input.gradingRubric?.trim()
      ? input.gradingRubric.trim()
      : null;

  return {
    questionType: input.questionType,
    topic,
    prompt,
    codeBlock,
    mediaUrl,
    difficulty,
    marks: Number(input.marks),
    negativeMarks: Number(negativeMarks),
    shuffleOptions:
      input.questionType === 'mcq_single' || input.questionType === 'mcq_multi'
        ? input.shuffleOptions ?? true
        : false,
    content,
    explanation,
    status,
    options: normalizedOptions,
    referenceAnswer,
    caseSensitive,
    gradingRubric,
  };
}

// --- Question Bank CRUD ---

export async function listQuestionBanks(
  db: DbExecutor,
  filters?: { subjectId?: string; search?: string }
): Promise<QuestionBankRecord[]> {
  const conditions: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.subjectId && filters.subjectId !== 'all') {
    conditions.push('qb.subject_id = ?');
    params.push(filters.subjectId);
  }
  if (filters?.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    conditions.push('(LOWER(qb.name) LIKE ? OR LOWER(qb.description) LIKE ? OR LOWER(s.name) LIKE ?)');
    params.push(q, q, q);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.all<QuestionBankRow>(
    `SELECT qb.id, qb.name, qb.subject_id, s.name AS subject_name, s.code AS subject_code,
            qb.description, qb.created_by, qb.created_at, qb.updated_at,
            COUNT(q.id) AS total_questions,
            COALESCE(SUM(CASE WHEN q.status = 'draft' THEN 1 ELSE 0 END), 0) AS draft_count,
            COALESCE(SUM(CASE WHEN q.status = 'published' THEN 1 ELSE 0 END), 0) AS published_count,
            COALESCE(SUM(CASE WHEN q.status = 'archived' THEN 1 ELSE 0 END), 0) AS archived_count
     FROM question_banks qb
     JOIN subjects s ON s.id = qb.subject_id
     LEFT JOIN questions q ON q.question_bank_id = qb.id
     ${whereSql}
     GROUP BY qb.id, s.id
     ORDER BY qb.updated_at DESC, qb.name ASC`,
    ...params
  );

  return rows.map(mapQuestionBankRow);
}

export async function getQuestionBankById(
  db: DbExecutor,
  id: string
): Promise<QuestionBankRecord> {
  const row = await db.get<QuestionBankRow>(
    `SELECT qb.id, qb.name, qb.subject_id, s.name AS subject_name, s.code AS subject_code,
            qb.description, qb.created_by, qb.created_at, qb.updated_at,
            COUNT(q.id) AS total_questions,
            COALESCE(SUM(CASE WHEN q.status = 'draft' THEN 1 ELSE 0 END), 0) AS draft_count,
            COALESCE(SUM(CASE WHEN q.status = 'published' THEN 1 ELSE 0 END), 0) AS published_count,
            COALESCE(SUM(CASE WHEN q.status = 'archived' THEN 1 ELSE 0 END), 0) AS archived_count
     FROM question_banks qb
     JOIN subjects s ON s.id = qb.subject_id
     LEFT JOIN questions q ON q.question_bank_id = qb.id
     WHERE qb.id = ?
     GROUP BY qb.id, s.id`,
    id
  );

  if (!row) {
    throw new DomainError(404, 'Question bank not found.');
  }
  return mapQuestionBankRow(row);
}

export async function createQuestionBank(
  db: DbClient,
  actorProfileId: string,
  input: { name: string; subjectId: string; description?: string }
): Promise<QuestionBankRecord> {
  const name = input.name.trim();
  if (!name) {
    throw new DomainError(400, 'Question bank name is required.');
  }

  const subject = await db.get<{ id: string; name: string }>(
    `SELECT id, name FROM subjects WHERE id = ?`,
    input.subjectId
  );
  if (!subject) {
    throw new DomainError(400, 'Selected subject does not exist.');
  }

  const duplicate = await db.get(
    `SELECT id FROM question_banks WHERE subject_id = ? AND LOWER(name) = LOWER(?)`,
    input.subjectId,
    name
  );
  if (duplicate) {
    throw new DomainError(409, 'A question bank with this name already exists for the selected subject.');
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const description = (input.description ?? '').trim();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO question_banks (id, name, subject_id, description, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      input.subjectId,
      description,
      actorProfileId,
      now,
      now
    );

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_BANK_CREATE',
      entityType: 'question_bank',
      entityId: id,
      metadata: { name, subjectId: input.subjectId, subjectName: subject.name },
    });
  });

  return getQuestionBankById(db, id);
}

export async function updateQuestionBank(
  db: DbClient,
  actorProfileId: string,
  id: string,
  input: { name?: string; subjectId?: string; description?: string }
): Promise<QuestionBankRecord> {
  const existing = await getQuestionBankById(db, id);
  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextSubjectId = input.subjectId !== undefined ? input.subjectId : existing.subjectId;
  const nextDescription =
    input.description !== undefined ? input.description.trim() : existing.description;

  if (!nextName) {
    throw new DomainError(400, 'Question bank name cannot be empty.');
  }

  if (nextSubjectId !== existing.subjectId) {
    const subject = await db.get(`SELECT id FROM subjects WHERE id = ?`, nextSubjectId);
    if (!subject) {
      throw new DomainError(400, 'Selected subject does not exist.');
    }
    const referencingExam = await db.get(
      `SELECT id FROM exams WHERE question_bank_id = ? AND subject_id != ? LIMIT 1`,
      id,
      nextSubjectId
    );
    if (referencingExam) {
      throw new DomainError(
        409,
        'Cannot change subject because existing examinations use this question bank under its current subject.'
      );
    }
  }

  const duplicate = await db.get(
    `SELECT id FROM question_banks WHERE subject_id = ? AND LOWER(name) = LOWER(?) AND id != ?`,
    nextSubjectId,
    nextName,
    id
  );
  if (duplicate) {
    throw new DomainError(409, 'Another question bank with this name already exists for the selected subject.');
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE question_banks
       SET name = ?, subject_id = ?, description = ?, updated_at = ?
       WHERE id = ?`,
      nextName,
      nextSubjectId,
      nextDescription,
      now,
      id
    );

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_BANK_UPDATE',
      entityType: 'question_bank',
      entityId: id,
      metadata: { name: nextName, subjectId: nextSubjectId },
    });
  });

  return getQuestionBankById(db, id);
}

export async function deleteQuestionBank(
  db: DbClient,
  actorProfileId: string,
  id: string
): Promise<void> {
  const existing = await getQuestionBankById(db, id);

  const examRef = await db.get(`SELECT id FROM exams WHERE question_bank_id = ? LIMIT 1`, id);
  if (examRef) {
    throw new DomainError(409, 'Cannot delete question bank while examinations reference it.');
  }

  const attemptRef = await db.get(
    `SELECT aq.id
     FROM attempt_questions aq
     JOIN questions q ON q.id = aq.question_id
     WHERE q.question_bank_id = ?
     LIMIT 1`,
    id
  );
  if (attemptRef) {
    throw new DomainError(
      409,
      'Cannot delete question bank because its questions have historical exam attempt records.'
    );
  }

  await withTransaction(db, async (tx) => {
    await tx.run(`DELETE FROM question_banks WHERE id = ?`, id);
    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_BANK_DELETE',
      entityType: 'question_bank',
      entityId: id,
      metadata: { name: existing.name, subjectId: existing.subjectId },
    });
  });
}

// --- Questions CRUD ---

export async function listQuestions(
  db: DbExecutor,
  bankId: string,
  filters?: {
    status?: QuestionStatus | 'all';
    questionType?: QuestionType | 'all';
    difficulty?: QuestionDifficulty | 'all';
    search?: string;
    topic?: string;
  }
): Promise<QuestionRecord[]> {
  await getQuestionBankById(db, bankId);

  const conditions: string[] = ['question_bank_id = ?'];
  const params: SqlParam[] = [bankId];

  if (filters?.status && filters.status !== 'all') {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters?.questionType && filters.questionType !== 'all') {
    conditions.push('question_type = ?');
    params.push(filters.questionType);
  }
  if (filters?.difficulty && filters.difficulty !== 'all') {
    conditions.push('difficulty = ?');
    params.push(filters.difficulty);
  }
  if (filters?.topic?.trim()) {
    conditions.push('LOWER(topic) = LOWER(?)');
    params.push(filters.topic.trim());
  }
  if (filters?.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    conditions.push('(LOWER(prompt) LIKE ? OR LOWER(topic) LIKE ?)');
    params.push(q, q);
  }

  const rows = await db.all<QuestionRow>(
    `SELECT id, question_bank_id, question_type, topic, prompt, code_block, media_url,
            difficulty, marks, negative_marks, shuffle_options, content_json,
            correct_answer_json, explanation, status, created_by, created_at, updated_at
     FROM questions
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC`,
    ...params
  );

  if (rows.length === 0) return [];

  const placeholders = rows.map(() => '?').join(', ');
  const optionRows = await db.all<QuestionOptionRow>(
    `SELECT id, question_id, option_text, option_order, is_correct
     FROM question_options
     WHERE question_id IN (${placeholders})
     ORDER BY option_order ASC`,
    ...rows.map((r) => r.id)
  );

  const optionsByQuestion = new Map<string, QuestionOptionRow[]>();
  for (const opt of optionRows) {
    const list = optionsByQuestion.get(opt.question_id) ?? [];
    list.push(opt);
    optionsByQuestion.set(opt.question_id, list);
  }

  return rows.map((row) => mapQuestionRow(row, optionsByQuestion.get(row.id) ?? []));
}

export async function getQuestionById(db: DbExecutor, questionId: string): Promise<QuestionRecord> {
  const row = await db.get<QuestionRow>(
    `SELECT id, question_bank_id, question_type, topic, prompt, code_block, media_url,
            difficulty, marks, negative_marks, shuffle_options, content_json,
            correct_answer_json, explanation, status, created_by, created_at, updated_at
     FROM questions
     WHERE id = ?`,
    questionId
  );

  if (!row) {
    throw new DomainError(404, 'Question not found.');
  }

  const optionRows = await db.all<QuestionOptionRow>(
    `SELECT id, question_id, option_text, option_order, is_correct
     FROM question_options
     WHERE question_id = ?
     ORDER BY option_order ASC`,
    questionId
  );

  return mapQuestionRow(row, optionRows);
}

export async function createQuestion(
  db: DbClient,
  actorProfileId: string,
  bankId: string,
  input: QuestionInput
): Promise<QuestionRecord> {
  await getQuestionBankById(db, bankId);
  const normalized = validateNormalizedQuestionInput(input);

  const questionId = crypto.randomUUID();
  const now = new Date().toISOString();

  const createdOptions = normalized.options.map((opt, idx) => ({
    id: crypto.randomUUID(),
    optionText: opt.optionText,
    optionOrder: idx + 1,
    isCorrect: opt.isCorrect,
  }));

  const correctAnswerConfig: QuestionCorrectAnswerConfig =
    normalized.questionType === 'mcq_single' || normalized.questionType === 'mcq_multi'
      ? { optionIds: createdOptions.filter((o) => o.isCorrect).map((o) => o.id) }
      : normalized.questionType === 'short_text'
        ? {
            referenceAnswer: normalized.referenceAnswer,
            caseSensitive: normalized.caseSensitive,
          }
        : {
            gradingRubric: normalized.gradingRubric,
          };

  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO questions (
         id, question_bank_id, question_type, topic, prompt, code_block, media_url,
         difficulty, marks, negative_marks, shuffle_options, content_json,
         correct_answer_json, explanation, status, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      questionId,
      bankId,
      normalized.questionType,
      normalized.topic,
      normalized.prompt,
      normalized.codeBlock,
      normalized.mediaUrl,
      normalized.difficulty,
      normalized.marks,
      normalized.negativeMarks,
      tx.bool(normalized.shuffleOptions),
      JSON.stringify(normalized.content),
      JSON.stringify(correctAnswerConfig),
      normalized.explanation,
      normalized.status,
      actorProfileId,
      now,
      now
    );

    for (const opt of createdOptions) {
      await tx.run(
        `INSERT INTO question_options (id, question_id, option_text, option_order, is_correct, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        opt.id,
        questionId,
        opt.optionText,
        opt.optionOrder,
        tx.bool(opt.isCorrect),
        now,
        now
      );
    }

    await tx.run(`UPDATE question_banks SET updated_at = ? WHERE id = ?`, now, bankId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_CREATE',
      entityType: 'question',
      entityId: questionId,
      metadata: {
        questionBankId: bankId,
        questionType: normalized.questionType,
        status: normalized.status,
        marks: normalized.marks,
      },
    });
  });

  return getQuestionById(db, questionId);
}

export async function updateQuestion(
  db: DbClient,
  actorProfileId: string,
  questionId: string,
  input: QuestionInput
): Promise<QuestionRecord> {
  const existing = await getQuestionById(db, questionId);
  const normalized = validateNormalizedQuestionInput(input);

  const hasAttempts = Boolean(
    await db.get(`SELECT id FROM attempt_questions WHERE question_id = ? LIMIT 1`, questionId)
  );
  if (hasAttempts) {
    if (existing.questionType !== normalized.questionType) {
      throw new DomainError(
        409,
        'Cannot change question type after exam attempts exist. Archive this question and create a new one.'
      );
    }
    if (existing.marks !== normalized.marks || existing.negativeMarks !== normalized.negativeMarks) {
      throw new DomainError(
        409,
        'Cannot change marks or negative marks after exam attempts exist. Archive this question and create a new one.'
      );
    }
    const existingOptIds = existing.options.map((o) => o.id).join(',');
    const incomingOptIds = normalized.options.map((o) => o.id ?? '').join(',');
    if (
      (normalized.questionType === 'mcq_single' || normalized.questionType === 'mcq_multi') &&
      existingOptIds !== incomingOptIds
    ) {
      throw new DomainError(
        409,
        'Cannot add, remove, or reorder options after exam attempts exist. Archive this question and create a new one.'
      );
    }
  }

  const now = new Date().toISOString();
  const existingOptionIds = new Set(existing.options.map((o) => o.id));
  const nextOptions = normalized.options.map((opt, idx) => ({
    id: opt.id && existingOptionIds.has(opt.id) ? opt.id : crypto.randomUUID(),
    optionText: opt.optionText,
    optionOrder: idx + 1,
    isCorrect: opt.isCorrect,
  }));

  const correctAnswerConfig: QuestionCorrectAnswerConfig =
    normalized.questionType === 'mcq_single' || normalized.questionType === 'mcq_multi'
      ? { optionIds: nextOptions.filter((o) => o.isCorrect).map((o) => o.id) }
      : normalized.questionType === 'short_text'
        ? {
            referenceAnswer: normalized.referenceAnswer,
            caseSensitive: normalized.caseSensitive,
          }
        : {
            gradingRubric: normalized.gradingRubric,
          };

  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE questions
       SET question_type = ?, topic = ?, prompt = ?, code_block = ?, media_url = ?,
           difficulty = ?, marks = ?, negative_marks = ?, shuffle_options = ?,
           content_json = ?, correct_answer_json = ?, explanation = ?, status = ?, updated_at = ?
       WHERE id = ?`,
      normalized.questionType,
      normalized.topic,
      normalized.prompt,
      normalized.codeBlock,
      normalized.mediaUrl,
      normalized.difficulty,
      normalized.marks,
      normalized.negativeMarks,
      tx.bool(normalized.shuffleOptions),
      JSON.stringify(normalized.content),
      JSON.stringify(correctAnswerConfig),
      normalized.explanation,
      normalized.status,
      now,
      questionId
    );

    await tx.run(`DELETE FROM question_options WHERE question_id = ?`, questionId);
    for (const opt of nextOptions) {
      await tx.run(
        `INSERT INTO question_options (id, question_id, option_text, option_order, is_correct, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        opt.id,
        questionId,
        opt.optionText,
        opt.optionOrder,
        tx.bool(opt.isCorrect),
        now,
        now
      );
    }

    await tx.run(`UPDATE question_banks SET updated_at = ? WHERE id = ?`, now, existing.questionBankId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_UPDATE',
      entityType: 'question',
      entityId: questionId,
      metadata: {
        questionBankId: existing.questionBankId,
        questionType: normalized.questionType,
        status: normalized.status,
      },
    });
  });

  return getQuestionById(db, questionId);
}

export async function updateQuestionStatus(
  db: DbClient,
  actorProfileId: string,
  questionId: string,
  nextStatus: QuestionStatus
): Promise<QuestionRecord> {
  const existing = await getQuestionById(db, questionId);

  if (nextStatus === 'published') {
    validateNormalizedQuestionInput({
      questionType: existing.questionType,
      topic: existing.topic,
      prompt: existing.prompt,
      codeBlock: existing.codeBlock,
      mediaUrl: existing.mediaUrl,
      difficulty: existing.difficulty,
      marks: existing.marks,
      negativeMarks: existing.negativeMarks,
      shuffleOptions: existing.shuffleOptions,
      multiSelectScoring: existing.content.multiSelectScoring,
      maxLength: existing.content.maxLength,
      referenceAnswer: existing.correctAnswer.referenceAnswer,
      caseSensitive: existing.correctAnswer.caseSensitive,
      gradingRubric: existing.correctAnswer.gradingRubric,
      explanation: existing.explanation,
      status: nextStatus,
      options: existing.options.map((o) => ({
        id: o.id,
        optionText: o.optionText,
        isCorrect: o.isCorrect,
      })),
    });
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE questions SET status = ?, updated_at = ? WHERE id = ?`,
      nextStatus,
      now,
      questionId
    );
    await tx.run(`UPDATE question_banks SET updated_at = ? WHERE id = ?`, now, existing.questionBankId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_STATUS_CHANGE',
      entityType: 'question',
      entityId: questionId,
      metadata: {
        questionBankId: existing.questionBankId,
        fromStatus: existing.status,
        toStatus: nextStatus,
      },
    });
  });

  return getQuestionById(db, questionId);
}

export async function deleteQuestion(
  db: DbClient,
  actorProfileId: string,
  questionId: string
): Promise<void> {
  const existing = await getQuestionById(db, questionId);

  const [attemptRef, answerRef] = await Promise.all([
    db.get(`SELECT id FROM attempt_questions WHERE question_id = ? LIMIT 1`, questionId),
    db.get(`SELECT id FROM answers WHERE question_id = ? LIMIT 1`, questionId),
  ]);
  if (attemptRef || answerRef) {
    throw new DomainError(
      409,
      'Cannot delete a question that has already been assigned to exam attempts. Archive it instead.'
    );
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(`DELETE FROM questions WHERE id = ?`, questionId);
    await tx.run(`UPDATE question_banks SET updated_at = ? WHERE id = ?`, now, existing.questionBankId);

    await writeAuditLog(tx, {
      actorProfileId,
      action: 'ADMIN_QUESTION_DELETE',
      entityType: 'question',
      entityId: questionId,
      metadata: {
        questionBankId: existing.questionBankId,
        questionType: existing.questionType,
      },
    });
  });
}

export async function getStudentQuestionPreview(
  db: DbExecutor,
  questionId: string
): Promise<StudentQuestionPayload> {
  const q = await getQuestionById(db, questionId);
  return toStudentQuestionProjection(q);
}

// --- Bulk Question Import (CSV & JSON) ---

function parseRfc4180CsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeQuestionHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function parseBooleanCell(raw: string | undefined, defaultValue: boolean): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return defaultValue;
  if (['true', '1', 'yes', 'y'].includes(v)) return true;
  if (['false', '0', 'no', 'n'].includes(v)) return false;
  return defaultValue;
}

function parseCorrectOptionIndices(raw: string | undefined, optionCount: number): number[] {
  const cleaned = (raw ?? '').trim();
  if (!cleaned) return [];
  const tokens = cleaned
    .split(/[,;|]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const indices = new Set<number>();
  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) {
      const idx = Number.parseInt(tok, 10) - 1;
      if (idx < 0 || idx >= optionCount) {
        throw new DomainError(
          400,
          `Correct option index "${tok}" is out of range (must be 1–${optionCount}).`
        );
      }
      indices.add(idx);
    } else if (/^[a-jA-J]$/.test(tok)) {
      const idx = tok.toUpperCase().charCodeAt(0) - 65;
      if (idx < 0 || idx >= optionCount) {
        throw new DomainError(
          400,
          `Correct option letter "${tok}" is out of range for ${optionCount} options.`
        );
      }
      indices.add(idx);
    } else {
      throw new DomainError(
        400,
        `Invalid correct_options entry "${tok}". Use 1-based numbers (e.g., 1 or "1,3") or letters (e.g., A or "A,C").`
      );
    }
  }
  return Array.from(indices);
}

function mapQuestionTypeAlias(raw: string | undefined): QuestionType {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v || v === 'mcq' || v === 'mcq_single' || v === 'single' || v === 'single_choice') {
    return 'mcq_single';
  }
  if (v === 'mcq_multi' || v === 'multi' || v === 'multiple' || v === 'multi_select') {
    return 'mcq_multi';
  }
  if (v === 'short_text' || v === 'short' || v === 'short_answer') {
    return 'short_text';
  }
  if (v === 'long_text' || v === 'long' || v === 'essay' || v === 'descriptive') {
    return 'long_text';
  }
  throw new DomainError(
    400,
    `Unsupported question_type "${raw}". Use mcq_single, mcq_multi, short_text, or long_text.`
  );
}

export function parseQuestionsCsvText(
  csvText: string,
  defaultStatus: QuestionStatus = 'published'
): {
  items: Array<{ row: number; promptPreview: string; input: QuestionInput }>;
  parseErrors: Array<{ row: number; promptPreview: string; message: string }>;
} {
  const rawRows = parseRfc4180CsvRows(csvText);
  if (rawRows.length < 2) {
    throw new DomainError(400, 'CSV must include a header row and at least one question row.');
  }

  const headers = rawRows[0]!.map(normalizeQuestionHeader);
  const idxOf = (...aliases: string[]) => headers.findIndex((h) => aliases.includes(h));

  const promptIdx = idxOf('prompt', 'question', 'question_text', 'title');
  if (promptIdx === -1) {
    throw new DomainError(400, 'CSV header must include a "prompt" (or "question") column.');
  }

  const typeIdx = idxOf('question_type', 'type');
  const topicIdx = idxOf('topic', 'category', 'unit');
  const marksIdx = idxOf('marks', 'points', 'score');
  const negMarksIdx = idxOf('negative_marks', 'negative', 'penalty');
  const difficultyIdx = idxOf('difficulty', 'level');
  const statusIdx = idxOf('status');
  const correctIdx = idxOf('correct_options', 'correct_option', 'correct', 'answer_key', 'answer');
  const shuffleIdx = idxOf('shuffle_options', 'shuffle');
  const multiScoringIdx = idxOf('multi_select_scoring', 'scoring');
  const codeIdx = idxOf('code_block', 'code');
  const mediaIdx = idxOf('media_url', 'image_url');
  const maxLenIdx = idxOf('max_length');
  const refAnswerIdx = idxOf('reference_answer', 'short_answer');
  const caseSensIdx = idxOf('case_sensitive');
  const rubricIdx = idxOf('grading_rubric', 'rubric');
  const explanationIdx = idxOf('explanation');

  const optionIndices: number[] = [];
  for (let n = 1; n <= 10; n += 1) {
    const idx = idxOf(`option_${n}`, `option${n}`, `opt_${n}`, `choice_${n}`);
    if (idx !== -1) optionIndices.push(idx);
  }

  const items: Array<{ row: number; promptPreview: string; input: QuestionInput }> = [];
  const parseErrors: Array<{ row: number; promptPreview: string; message: string }> = [];

  for (let i = 1; i < rawRows.length; i += 1) {
    const rowNumber = i + 1;
    const cols = rawRows[i]!;
    const prompt = (cols[promptIdx] ?? '').trim();
    const promptPreview = prompt.slice(0, 60) || `Row ${rowNumber}`;

    try {
      const questionType = mapQuestionTypeAlias(typeIdx >= 0 ? cols[typeIdx] : undefined);

      const rawMarks = marksIdx >= 0 ? (cols[marksIdx] ?? '').trim() : '';
      const marks = rawMarks ? Number(rawMarks) : 1;

      const rawNeg = negMarksIdx >= 0 ? (cols[negMarksIdx] ?? '').trim() : '';
      const negativeMarks = rawNeg ? Number(rawNeg) : 0;

      const rawDiff = difficultyIdx >= 0 ? (cols[difficultyIdx] ?? '').trim().toLowerCase() : '';
      let difficulty: QuestionDifficulty = 'medium';
      if (rawDiff) {
        if (rawDiff === 'easy' || rawDiff === 'medium' || rawDiff === 'hard') {
          difficulty = rawDiff;
        } else {
          throw new DomainError(400, `Invalid difficulty "${rawDiff}". Use easy, medium, or hard.`);
        }
      }

      const rawStatus = statusIdx >= 0 ? (cols[statusIdx] ?? '').trim().toLowerCase() : '';
      let status: QuestionStatus = defaultStatus;
      if (rawStatus) {
        if (rawStatus === 'draft' || rawStatus === 'published' || rawStatus === 'archived') {
          status = rawStatus;
        } else {
          throw new DomainError(400, `Invalid status "${rawStatus}". Use draft, published, or archived.`);
        }
      }

      let options: QuestionOptionInput[] | undefined;
      if (questionType === 'mcq_single' || questionType === 'mcq_multi') {
        const optionTexts = optionIndices
          .map((colIdx) => (cols[colIdx] ?? '').trim())
          .filter((txt) => txt.length > 0);
        const correctList = parseCorrectOptionIndices(
          correctIdx >= 0 ? cols[correctIdx] : undefined,
          optionTexts.length
        );
        const correctSet = new Set(correctList);
        options = optionTexts.map((optionText, idx) => ({
          optionText,
          isCorrect: correctSet.has(idx),
        }));
      }

      const rawMaxLen = maxLenIdx >= 0 ? (cols[maxLenIdx] ?? '').trim() : '';
      const maxLength = rawMaxLen ? Number(rawMaxLen) : null;

      const rawMulti =
        multiScoringIdx >= 0 ? (cols[multiScoringIdx] ?? '').trim().toLowerCase() : '';
      const multiSelectScoring: MultiSelectScoring | undefined =
        rawMulti === 'partial_credit'
          ? 'partial_credit'
          : rawMulti === 'exact_match' || !rawMulti
            ? 'exact_match'
            : (() => {
                throw new DomainError(
                  400,
                  `Invalid multi_select_scoring "${rawMulti}". Use exact_match or partial_credit.`
                );
              })();

      const input: QuestionInput = {
        questionType,
        prompt,
        topic: topicIdx >= 0 ? (cols[topicIdx] ?? '').trim() : '',
        codeBlock: codeIdx >= 0 ? cols[codeIdx] || null : null,
        mediaUrl: mediaIdx >= 0 ? cols[mediaIdx] || null : null,
        difficulty,
        marks,
        negativeMarks,
        shuffleOptions: shuffleIdx >= 0 ? parseBooleanCell(cols[shuffleIdx], true) : true,
        multiSelectScoring,
        maxLength,
        referenceAnswer: refAnswerIdx >= 0 ? cols[refAnswerIdx] || null : null,
        caseSensitive: caseSensIdx >= 0 ? parseBooleanCell(cols[caseSensIdx], false) : false,
        gradingRubric: rubricIdx >= 0 ? cols[rubricIdx] || null : null,
        explanation: explanationIdx >= 0 ? cols[explanationIdx] || null : null,
        status,
        options,
      };

      validateNormalizedQuestionInput(input);
      items.push({ row: rowNumber, promptPreview, input });
    } catch (err) {
      parseErrors.push({
        row: rowNumber,
        promptPreview,
        message: err instanceof Error ? err.message : 'Invalid question row.',
      });
    }
  }

  return { items, parseErrors };
}

export function parseQuestionsJsonText(
  jsonText: string,
  defaultStatus: QuestionStatus = 'published'
): {
  items: Array<{ row: number; promptPreview: string; input: QuestionInput }>;
  parseErrors: Array<{ row: number; promptPreview: string; message: string }>;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new DomainError(400, 'Invalid JSON syntax. Provide a JSON array of questions or { "questions": [...] }.');
  }

  const rawArray = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
      ? ((parsed as { questions: unknown[] }).questions)
      : null;

  if (!rawArray || rawArray.length === 0) {
    throw new DomainError(400, 'JSON must contain a non-empty array of question objects.');
  }

  const items: Array<{ row: number; promptPreview: string; input: QuestionInput }> = [];
  const parseErrors: Array<{ row: number; promptPreview: string; message: string }> = [];

  for (let i = 0; i < rawArray.length; i += 1) {
    const rowNumber = i + 1;
    const raw = rawArray[i];
    if (!raw || typeof raw !== 'object') {
      parseErrors.push({
        row: rowNumber,
        promptPreview: `Item ${rowNumber}`,
        message: 'Question entry must be a JSON object.',
      });
      continue;
    }

    const obj = raw as Record<string, unknown>;
    const prompt = typeof obj.prompt === 'string' ? obj.prompt : '';
    const promptPreview = prompt.trim().slice(0, 60) || `Item ${rowNumber}`;

    try {
      const questionType = mapQuestionTypeAlias(
        typeof obj.questionType === 'string'
          ? obj.questionType
          : typeof obj.question_type === 'string'
            ? obj.question_type
            : typeof obj.type === 'string'
              ? obj.type
              : undefined
      );

      let options: QuestionOptionInput[] | undefined;
      if (Array.isArray(obj.options)) {
        options = obj.options.map((opt, idx) => {
          if (typeof opt === 'string') {
            return { optionText: opt, isCorrect: false };
          }
          if (opt && typeof opt === 'object') {
            const o = opt as Record<string, unknown>;
            const optionText =
              typeof o.optionText === 'string'
                ? o.optionText
                : typeof o.option_text === 'string'
                  ? o.option_text
                  : typeof o.text === 'string'
                    ? o.text
                    : '';
            const isCorrect = Boolean(o.isCorrect ?? o.is_correct ?? o.correct);
            return { optionText, isCorrect };
          }
          throw new DomainError(400, `Option ${idx + 1} must be an object with optionText and isCorrect.`);
        });
      }

      const input: QuestionInput = {
        questionType,
        prompt,
        topic: typeof obj.topic === 'string' ? obj.topic : '',
        codeBlock:
          typeof obj.codeBlock === 'string'
            ? obj.codeBlock
            : typeof obj.code_block === 'string'
              ? obj.code_block
              : null,
        mediaUrl:
          typeof obj.mediaUrl === 'string'
            ? obj.mediaUrl
            : typeof obj.media_url === 'string'
              ? obj.media_url
              : null,
        difficulty:
          obj.difficulty === 'easy' || obj.difficulty === 'medium' || obj.difficulty === 'hard'
            ? obj.difficulty
            : 'medium',
        marks: typeof obj.marks === 'number' ? obj.marks : Number(obj.marks ?? 1),
        negativeMarks:
          typeof obj.negativeMarks === 'number'
            ? obj.negativeMarks
            : typeof obj.negative_marks === 'number'
              ? obj.negative_marks
              : 0,
        shuffleOptions:
          typeof obj.shuffleOptions === 'boolean'
            ? obj.shuffleOptions
            : typeof obj.shuffle_options === 'boolean'
              ? obj.shuffle_options
              : true,
        multiSelectScoring:
          obj.multiSelectScoring === 'partial_credit' || obj.multi_select_scoring === 'partial_credit'
            ? 'partial_credit'
            : 'exact_match',
        maxLength:
          typeof obj.maxLength === 'number'
            ? obj.maxLength
            : typeof obj.max_length === 'number'
              ? obj.max_length
              : null,
        referenceAnswer:
          typeof obj.referenceAnswer === 'string'
            ? obj.referenceAnswer
            : typeof obj.reference_answer === 'string'
              ? obj.reference_answer
              : null,
        caseSensitive: Boolean(obj.caseSensitive ?? obj.case_sensitive ?? false),
        gradingRubric:
          typeof obj.gradingRubric === 'string'
            ? obj.gradingRubric
            : typeof obj.grading_rubric === 'string'
              ? obj.grading_rubric
              : null,
        explanation: typeof obj.explanation === 'string' ? obj.explanation : null,
        status:
          obj.status === 'draft' || obj.status === 'published' || obj.status === 'archived'
            ? obj.status
            : defaultStatus,
        options,
      };

      validateNormalizedQuestionInput(input);
      items.push({ row: rowNumber, promptPreview, input });
    } catch (err) {
      parseErrors.push({
        row: rowNumber,
        promptPreview,
        message: err instanceof Error ? err.message : 'Invalid question object.',
      });
    }
  }

  return { items, parseErrors };
}

export async function bulkImportQuestions(
  db: DbClient,
  actorProfileId: string,
  bankId: string,
  params: {
    format: 'csv' | 'json';
    content: string;
    defaultStatus?: QuestionStatus;
  }
): Promise<BulkQuestionImportResult> {
  await getQuestionBankById(db, bankId);
  const defaultStatus: QuestionStatus = params.defaultStatus ?? 'published';

  const parsed =
    params.format === 'json'
      ? parseQuestionsJsonText(params.content, defaultStatus)
      : parseQuestionsCsvText(params.content, defaultStatus);

  const totalRows = parsed.items.length + parsed.parseErrors.length;
  if (totalRows === 0) {
    throw new DomainError(400, 'No questions found to import.');
  }
  if (totalRows > 500) {
    throw new DomainError(400, 'Bulk import is limited to 500 questions per batch.');
  }

  const now = new Date().toISOString();
  let importedCount = 0;

  if (parsed.items.length > 0) {
    await withTransaction(db, async (tx) => {
      for (const entry of parsed.items) {
        const normalized = validateNormalizedQuestionInput(entry.input);
        const questionId = crypto.randomUUID();
        const createdOptions = normalized.options.map((opt, idx) => ({
          id: crypto.randomUUID(),
          optionText: opt.optionText,
          optionOrder: idx + 1,
          isCorrect: opt.isCorrect,
        }));

        const correctAnswerConfig: QuestionCorrectAnswerConfig =
          normalized.questionType === 'mcq_single' || normalized.questionType === 'mcq_multi'
            ? { optionIds: createdOptions.filter((o) => o.isCorrect).map((o) => o.id) }
            : normalized.questionType === 'short_text'
              ? {
                  referenceAnswer: normalized.referenceAnswer,
                  caseSensitive: normalized.caseSensitive,
                }
              : {
                  gradingRubric: normalized.gradingRubric,
                };

        await tx.run(
          `INSERT INTO questions (
             id, question_bank_id, question_type, topic, prompt, code_block, media_url,
             difficulty, marks, negative_marks, shuffle_options, content_json,
             correct_answer_json, explanation, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          questionId,
          bankId,
          normalized.questionType,
          normalized.topic,
          normalized.prompt,
          normalized.codeBlock,
          normalized.mediaUrl,
          normalized.difficulty,
          normalized.marks,
          normalized.negativeMarks,
          tx.bool(normalized.shuffleOptions),
          JSON.stringify(normalized.content),
          JSON.stringify(correctAnswerConfig),
          normalized.explanation,
          normalized.status,
          actorProfileId,
          now,
          now
        );

        for (const opt of createdOptions) {
          await tx.run(
            `INSERT INTO question_options (id, question_id, option_text, option_order, is_correct, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            opt.id,
            questionId,
            opt.optionText,
            opt.optionOrder,
            tx.bool(opt.isCorrect),
            now,
            now
          );
        }
        importedCount += 1;
      }

      await tx.run(`UPDATE question_banks SET updated_at = ? WHERE id = ?`, now, bankId);

      await writeAuditLog(tx, {
        actorProfileId,
        action: 'ADMIN_QUESTION_BULK_IMPORT',
        entityType: 'question_bank',
        entityId: bankId,
        metadata: {
          format: params.format,
          totalRows,
          importedCount,
          skippedCount: parsed.parseErrors.length,
        },
      });
    });
  }

  return {
    totalRows,
    importedCount,
    skippedCount: parsed.parseErrors.length,
    errors: parsed.parseErrors,
  };
}
