import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { DomainError } from '../services/institution.ts';
import {
  bulkImportQuestions,
  createQuestion,
  createQuestionBank,
  deleteQuestion,
  deleteQuestionBank,
  getQuestionById,
  getStudentQuestionPreview,
  listQuestionBanks,
  listQuestions,
  updateQuestion,
  updateQuestionBank,
  updateQuestionStatus,
} from '../services/questionBank.ts';

const bankCreateSchema = z.object({
  name: z.string().trim().min(1, 'Question bank name is required.').max(140),
  subjectId: z.string().trim().min(1, 'Subject is required.'),
  description: z.string().trim().max(500).optional(),
});

const bankUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  subjectId: z.string().trim().min(1).optional(),
  description: z.string().trim().max(500).optional(),
});

const questionOptionSchema = z.object({
  id: z.string().optional(),
  optionText: z.string().trim().min(1, 'Option text cannot be empty.').max(2000),
  isCorrect: z.boolean(),
});

const questionPayloadSchema = z.object({
  questionType: z.enum(['mcq_single', 'mcq_multi', 'short_text', 'long_text']),
  topic: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1, 'Question prompt is required.').max(10000),
  codeBlock: z.string().max(10000).nullable().optional(),
  mediaUrl: z.string().trim().max(1000).nullable().optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  marks: z.number().finite().positive('Marks must be greater than zero.').max(1000),
  negativeMarks: z.number().finite().min(0, 'Negative marks cannot be negative.').max(1000).optional(),
  shuffleOptions: z.boolean().optional(),
  multiSelectScoring: z.enum(['exact_match', 'partial_credit']).optional(),
  maxLength: z.number().int().min(10).max(50000).nullable().optional(),
  referenceAnswer: z.string().max(2000).nullable().optional(),
  caseSensitive: z.boolean().optional(),
  gradingRubric: z.string().max(4000).nullable().optional(),
  explanation: z.string().max(4000).nullable().optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  options: z.array(questionOptionSchema).max(10).optional(),
});

const questionStatusSchema = z.object({
  status: z.enum(['draft', 'published', 'archived']),
});

const bulkImportSchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z.string().trim().min(1, 'Paste or upload CSV/JSON question content to import.').max(2_000_000),
  defaultStatus: z.enum(['draft', 'published', 'archived']).optional(),
});

function handleDomainError(res: express.Response, err: unknown) {
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('Admin question bank API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createQuestionBankRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  // Strict server-side RBAC enforcement for all question bank endpoints
  router.use(requireAuth, requireRole('admin'));

  // Question Banks
  router.get('/question-banks', async (req, res) => {
    try {
      const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      return res.json({ items: await listQuestionBanks(db, { subjectId, search }) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/question-banks', async (req: AuthenticatedRequest, res) => {
    const parsed = bankCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      const item = await createQuestionBank(db, req.auth!.user.id, parsed.data);
      return res.status(201).json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/question-banks/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = bankUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      const item = await updateQuestionBank(db, req.auth!.user.id, String(req.params.id), parsed.data);
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.delete('/question-banks/:id', async (req: AuthenticatedRequest, res) => {
    try {
      await deleteQuestionBank(db, req.auth!.user.id, String(req.params.id));
      return res.json({ ok: true });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Questions inside a bank
  router.get('/question-banks/:bankId/questions', async (req, res) => {
    const status =
      req.query.status === 'draft' || req.query.status === 'published' || req.query.status === 'archived'
        ? req.query.status
        : 'all';
    const questionType =
      req.query.questionType === 'mcq_single' ||
      req.query.questionType === 'mcq_multi' ||
      req.query.questionType === 'short_text' ||
      req.query.questionType === 'long_text'
        ? req.query.questionType
        : 'all';
    const difficulty =
      req.query.difficulty === 'easy' ||
      req.query.difficulty === 'medium' ||
      req.query.difficulty === 'hard'
        ? req.query.difficulty
        : 'all';
    const topic = typeof req.query.topic === 'string' ? req.query.topic : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;

    try {
      const items = await listQuestions(db, String(req.params.bankId), {
        status,
        questionType,
        difficulty,
        topic,
        search,
      });
      return res.json({ items });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/question-banks/:bankId/questions', async (req: AuthenticatedRequest, res) => {
    const parsed = questionPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question input.' });
    }
    try {
      const item = await createQuestion(db, req.auth!.user.id, String(req.params.bankId), parsed.data);
      return res.status(201).json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/question-banks/:bankId/questions/bulk-import', async (req: AuthenticatedRequest, res) => {
    const parsed = bulkImportSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid bulk import payload.' });
    }
    try {
      const result = await bulkImportQuestions(db, req.auth!.user.id, String(req.params.bankId), parsed.data);
      return res.json({ result });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Individual Question operations
  router.get('/questions/:id', async (req, res) => {
    try {
      return res.json({ item: await getQuestionById(db, String(req.params.id)) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.get('/questions/:id/student-preview', async (req, res) => {
    try {
      return res.json({ item: await getStudentQuestionPreview(db, String(req.params.id)) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/questions/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = questionPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question input.' });
    }
    try {
      const item = await updateQuestion(db, req.auth!.user.id, String(req.params.id), parsed.data);
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/questions/:id/status', async (req: AuthenticatedRequest, res) => {
    const parsed = questionStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid status.' });
    }
    try {
      const item = await updateQuestionStatus(
        db,
        req.auth!.user.id,
        String(req.params.id),
        parsed.data.status
      );
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.delete('/questions/:id', async (req: AuthenticatedRequest, res) => {
    try {
      await deleteQuestion(db, req.auth!.user.id, String(req.params.id));
      return res.json({ ok: true });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  return router;
}
