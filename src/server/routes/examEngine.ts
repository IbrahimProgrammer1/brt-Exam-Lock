import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  ExamEngineError,
  getStudentExamSession,
  saveStudentAnswer,
  startStudentExam,
  submitStudentExam,
} from '../services/examEngine.ts';
import { DomainError } from '../services/institution.ts';
import type { ExamWsHub } from '../ws.ts';

const saveAnswerSchema = z.object({
  selectedOptionId: z.string().nullable().optional(),
  selectedOptionIds: z.array(z.string()).max(20).optional(),
  textAnswer: z.string().max(50000).optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

function handleExamEngineError(res: express.Response, err: unknown) {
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
  console.error('Exam engine API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createExamEngineRouter(db: DbClient, wsHub?: ExamWsHub): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const autosaveLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 180,
    keyPrefix: 'exam_autosave',
  });

  const actionLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 40,
    keyPrefix: 'exam_action',
  });

  router.post(
    '/exams/:examId/start',
    requireAuth,
    requireRole('student'),
    actionLimiter,
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      try {
        const item = await startStudentExam(
          db,
          {
            studentId,
            actorProfileId: req.auth!.user.id,
            examId: String(req.params.examId),
          },
          wsHub
        );
        return res.status(200).json({ item });
      } catch (err) {
        return handleExamEngineError(res, err);
      }
    }
  );

  router.get(
    '/sessions/:sessionId',
    requireAuth,
    requireRole('student'),
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      try {
        const item = await getStudentExamSession(
          db,
          {
            studentId,
            actorProfileId: req.auth!.user.id,
            sessionId: String(req.params.sessionId),
          },
          wsHub
        );
        return res.json({ item });
      } catch (err) {
        return handleExamEngineError(res, err);
      }
    }
  );

  router.put(
    '/sessions/:sessionId/answers/:questionId',
    requireAuth,
    requireRole('student'),
    autosaveLimiter,
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      const parsed = saveAnswerSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid answer payload.',
        });
      }
      try {
        const item = await saveStudentAnswer(
          db,
          {
            studentId,
            actorProfileId: req.auth!.user.id,
            sessionId: String(req.params.sessionId),
            questionId: String(req.params.questionId),
            answer: {
              selectedOptionId: parsed.data.selectedOptionId,
              selectedOptionIds: parsed.data.selectedOptionIds,
              textAnswer: parsed.data.textAnswer,
            },
            expectedVersion: parsed.data.expectedVersion,
          },
          wsHub
        );
        return res.json({ item });
      } catch (err) {
        return handleExamEngineError(res, err);
      }
    }
  );

  router.post(
    '/sessions/:sessionId/submit',
    requireAuth,
    requireRole('student'),
    actionLimiter,
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      try {
        const item = await submitStudentExam(
          db,
          {
            studentId,
            actorProfileId: req.auth!.user.id,
            sessionId: String(req.params.sessionId),
          },
          wsHub
        );
        return res.json({ item });
      } catch (err) {
        return handleExamEngineError(res, err);
      }
    }
  );

  return router;
}
