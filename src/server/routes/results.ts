import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { ExamEngineError } from '../services/examEngine.ts';
import { DomainError } from '../services/institution.ts';
import {
  exportAuditLogsCsv,
  exportIncidentsCsv,
  exportResultsCsv,
  getAdminResultsSnapshot,
  getStudentReleasedResultDetail,
  gradeDescriptiveResponse,
  listDescriptiveGradingQueue,
  listStudentResults,
  updateExamResultRelease,
} from '../services/results.ts';

const gradeDescriptiveSchema = z.object({
  awardedMarks: z.number().finite().min(0, 'Awarded marks cannot be negative.').max(10000),
  feedback: z.string().trim().max(2000).optional(),
});

const releaseResultsSchema = z.object({
  released: z.boolean(),
  showExplanations: z.boolean().optional(),
  resultReleaseAt: z.string().trim().nullable().optional(),
});

function handleResultsError(res: express.Response, err: unknown) {
  if (err instanceof ExamEngineError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(err.extra ?? {}),
    });
  }
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('Results & grading API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

function parseQueueStatus(raw: unknown): 'all' | 'pending' | 'graded' {
  if (raw === 'pending' || raw === 'graded') return raw;
  return 'all';
}

function parseResultStatus(raw: unknown): 'all' | 'pending_review' | 'passed' | 'failed' {
  if (raw === 'pending_review' || raw === 'passed' || raw === 'failed') return raw;
  return 'all';
}

export function createAdminResultsRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const gradingLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'admin_grading_write',
  });

  const exportLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'admin_csv_export',
  });

  router.use(requireAuth, requireRole('admin'));

  router.get('/grading-queue', async (req: AuthenticatedRequest, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : undefined;
      const status = parseQueueStatus(req.query.status);
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const snapshot = await listDescriptiveGradingQueue(
        db,
        { role: 'admin', profileId: req.auth!.user.id },
        { examId, status, search }
      );
      return res.json({ item: snapshot });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.post(
    '/grading/:sessionId/questions/:questionId',
    gradingLimiter,
    async (req: AuthenticatedRequest, res) => {
      const parsed = gradeDescriptiveSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid grading payload.',
        });
      }
      try {
        const item = await gradeDescriptiveResponse(
          db,
          { role: 'admin', profileId: req.auth!.user.id },
          {
            sessionId: String(req.params.sessionId),
            questionId: String(req.params.questionId),
            awardedMarks: parsed.data.awardedMarks,
            feedback: parsed.data.feedback,
          }
        );
        return res.json({ item });
      } catch (err) {
        return handleResultsError(res, err);
      }
    }
  );

  router.get('/results', async (req, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : undefined;
      const resultStatus = parseResultStatus(req.query.resultStatus);
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const item = await getAdminResultsSnapshot(db, { examId, resultStatus, search });
      return res.json({ item });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.post('/exams/:examId/results-release', gradingLimiter, async (req: AuthenticatedRequest, res) => {
    const parsed = releaseResultsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid result release payload.',
      });
    }
    try {
      const item = await updateExamResultRelease(
        db,
        req.auth!.user.id,
        String(req.params.examId),
        parsed.data
      );
      return res.json({ item });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.get('/reports/results.csv', exportLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : undefined;
      const resultStatus = parseResultStatus(req.query.resultStatus);
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const csv = await exportResultsCsv(db, req.auth!.user.id, { examId, resultStatus, search });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="examlock-results.csv"');
      return res.status(200).send(csv);
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.get('/reports/incidents.csv', exportLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : undefined;
      const csv = await exportIncidentsCsv(db, req.auth!.user.id, { examId });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="examlock-incidents.csv"');
      return res.status(200).send(csv);
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.get('/reports/audit-logs.csv', exportLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const action = typeof req.query.action === 'string' ? req.query.action : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const csv = await exportAuditLogsCsv(db, req.auth!.user.id, { action, search });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="examlock-audit-logs.csv"');
      return res.status(200).send(csv);
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  return router;
}

export function createTeacherGradingRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const gradingLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'teacher_grading_write',
  });

  router.use(requireAuth, requireRole('teacher'));

  router.get('/grading-queue', async (req: AuthenticatedRequest, res) => {
    const teacherId = req.auth!.user.teacherId;
    if (!teacherId) {
      return res.status(403).json({ error: 'Teacher profile record not found.' });
    }
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : undefined;
      const status = parseQueueStatus(req.query.status);
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const snapshot = await listDescriptiveGradingQueue(
        db,
        { role: 'teacher', profileId: req.auth!.user.id, teacherId },
        { examId, status, search }
      );
      return res.json({ item: snapshot });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.post(
    '/grading/:sessionId/questions/:questionId',
    gradingLimiter,
    async (req: AuthenticatedRequest, res) => {
      const teacherId = req.auth!.user.teacherId;
      if (!teacherId) {
        return res.status(403).json({ error: 'Teacher profile record not found.' });
      }
      const parsed = gradeDescriptiveSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid grading payload.',
        });
      }
      try {
        const item = await gradeDescriptiveResponse(
          db,
          { role: 'teacher', profileId: req.auth!.user.id, teacherId },
          {
            sessionId: String(req.params.sessionId),
            questionId: String(req.params.questionId),
            awardedMarks: parsed.data.awardedMarks,
            feedback: parsed.data.feedback,
          }
        );
        return res.json({ item });
      } catch (err) {
        return handleResultsError(res, err);
      }
    }
  );

  return router;
}

export function createStudentResultsRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  router.use(requireAuth, requireRole('student'));

  router.get('/results', async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    try {
      return res.json({ items: await listStudentResults(db, studentId) });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  router.get('/results/:sessionId', async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    try {
      const item = await getStudentReleasedResultDetail(db, studentId, String(req.params.sessionId));
      return res.json({ item });
    } catch (err) {
      return handleResultsError(res, err);
    }
  });

  return router;
}
