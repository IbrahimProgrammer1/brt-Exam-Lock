import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { sweepExpiredExamSessions } from '../services/examEngine.ts';
import {
  createExam,
  deleteExam,
  getExamDetail,
  getStudentAssignedExam,
  listExams,
  listStudentAssignedExams,
  listTeacherAssignedExams,
  setExamAssignments,
  updateExam,
  updateExamStatus,
} from '../services/exams.ts';
import { DomainError } from '../services/institution.ts';

const violationPolicySchema = z.object({
  warningThreshold: z.number().int().min(0).max(20).optional(),
  suspendThreshold: z.number().int().min(1).max(20).optional(),
  requireFullscreen: z.boolean().optional(),
});

const examUpsertSchema = z.object({
  title: z.string().trim().min(1, 'Examination title is required.').max(180),
  description: z.string().trim().max(2000).optional(),
  instructions: z.string().trim().max(5000).optional(),
  subjectId: z.string().trim().min(1, 'Subject is required.'),
  questionBankId: z.string().trim().min(1, 'Question bank is required.'),
  durationSeconds: z.number().int().min(60, 'Duration must be at least 60 seconds.').max(28800),
  availableFrom: z.string().trim().min(1, 'Start time is required.'),
  availableUntil: z.string().trim().min(1, 'Closing time is required.'),
  totalMarks: z.number().finite().positive('Total marks must be greater than zero.').max(10000),
  passingMarks: z.number().finite().min(0, 'Passing marks cannot be negative.').max(10000),
  questionsToSelect: z.number().int().min(1, 'Select at least 1 question.').max(500),
  randomizeQuestions: z.boolean().optional(),
  randomizeOptions: z.boolean().optional(),
  allowPreviousNavigation: z.boolean().optional(),
  allowManualQrFallback: z.boolean().optional(),
  resultReleaseAt: z.string().trim().nullable().optional(),
  showExplanations: z.boolean().optional(),
  violationPolicy: violationPolicySchema.optional(),
});

const examStatusSchema = z.object({
  status: z.enum(['draft', 'scheduled', 'active', 'completed', 'archived']),
});

const examAssignmentsSchema = z.object({
  batchIds: z.array(z.string().trim().min(1)).max(500),
  studentIds: z.array(z.string().trim().min(1)).max(2000),
  teachers: z
    .array(
      z.object({
        teacherId: z.string().trim().min(1),
        canSuspend: z.boolean().optional(),
        canResume: z.boolean().optional(),
      })
    )
    .max(200),
});

function handleDomainError(res: express.Response, err: unknown) {
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('Examination API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createAdminExamsRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  router.use(requireAuth, requireRole('admin'));

  router.get('/exams', async (req, res) => {
    try {
      const status =
        req.query.status === 'draft' ||
        req.query.status === 'scheduled' ||
        req.query.status === 'active' ||
        req.query.status === 'completed' ||
        req.query.status === 'archived'
          ? req.query.status
          : 'all';
      const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      return res.json({ items: await listExams(db, { status, subjectId, search }) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/exams', async (req: AuthenticatedRequest, res) => {
    const parsed = examUpsertSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid examination payload.' });
    }
    try {
      const item = await createExam(db, req.auth!.user.id, parsed.data);
      return res.status(201).json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.get('/exams/:id', async (req, res) => {
    try {
      return res.json({ item: await getExamDetail(db, String(req.params.id)) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/exams/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = examUpsertSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid examination payload.' });
    }
    try {
      const item = await updateExam(db, req.auth!.user.id, String(req.params.id), parsed.data);
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/exams/:id/status', async (req: AuthenticatedRequest, res) => {
    const parsed = examStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid exam status.' });
    }
    try {
      const item = await updateExamStatus(db, req.auth!.user.id, String(req.params.id), parsed.data.status);
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.put('/exams/:id/assignments', async (req: AuthenticatedRequest, res) => {
    const parsed = examAssignmentsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid assignment payload.' });
    }
    try {
      const item = await setExamAssignments(db, req.auth!.user.id, String(req.params.id), parsed.data);
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.delete('/exams/:id', async (req: AuthenticatedRequest, res) => {
    try {
      await deleteExam(db, req.auth!.user.id, String(req.params.id));
      return res.json({ ok: true });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  return router;
}

export function createTeacherExamsRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  router.use(requireAuth, requireRole('teacher'));

  router.get('/exams', async (req: AuthenticatedRequest, res) => {
    const teacherId = req.auth!.user.teacherId;
    if (!teacherId) {
      return res.status(403).json({ error: 'Teacher profile record not found.' });
    }
    try {
      await sweepExpiredExamSessions(db);
      return res.json({ items: await listTeacherAssignedExams(db, teacherId) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  return router;
}

export function createStudentExamsRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  router.use(requireAuth, requireRole('student'));

  router.get('/exams', async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    try {
      await sweepExpiredExamSessions(db);
      return res.json({ items: await listStudentAssignedExams(db, studentId) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.get('/exams/:examId', async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    try {
      await sweepExpiredExamSessions(db);
      const item = await getStudentAssignedExam(db, studentId, String(req.params.examId));
      return res.json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  return router;
}
