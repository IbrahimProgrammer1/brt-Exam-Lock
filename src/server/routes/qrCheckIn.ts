import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { DomainError } from '../services/institution.ts';
import {
  authorizeTeacherQrToken,
  createOrGetStudentCheckIn,
  getStudentCheckInSessionState,
  listTeacherExamCheckIns,
  QrDomainError,
  refreshStudentQrToken,
  validateTeacherQrToken,
} from '../services/qrCheckIn.ts';
import type { ExamWsHub } from '../ws.ts';

const createCheckInSchema = z.object({
  examId: z.string().trim().min(1, 'Examination ID is required.'),
});

const refreshQrSchema = z.object({
  sessionId: z.string().trim().min(1, 'Check-in session ID is required.'),
});

const validateQrSchema = z.object({
  token: z.string().trim().min(1, 'QR token is required.').max(512),
  expectedExamId: z.string().trim().optional(),
  entryMethod: z.enum(['camera', 'manual']).optional(),
});

const authorizeQrSchema = z.object({
  token: z.string().trim().min(1, 'QR token is required.').max(512),
  expectedExamId: z.string().trim().optional(),
  entryMethod: z.enum(['camera', 'manual']).optional(),
  decision: z.enum(['authorize', 'reject']).optional(),
  reason: z.string().trim().max(500).optional(),
});

function handleQrError(res: express.Response, err: unknown) {
  if (err instanceof QrDomainError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('QR check-in API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createStudentQrRouter(db: DbClient, wsHub?: ExamWsHub): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);
  const studentQrLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'student_qr',
  });

  router.use(requireAuth, requireRole('student'));

  router.post('/check-in/create', studentQrLimiter, async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    const parsed = createCheckInSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    }
    try {
      const state = await createOrGetStudentCheckIn(
        db,
        {
          studentId,
          actorProfileId: req.auth!.user.id,
          examId: parsed.data.examId,
        },
        wsHub
      );
      return res.status(201).json({ item: state });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  router.post('/qr/refresh', studentQrLimiter, async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    const parsed = refreshQrSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    }
    try {
      const state = await refreshStudentQrToken(db, {
        studentId,
        actorProfileId: req.auth!.user.id,
        sessionId: parsed.data.sessionId,
      });
      return res.json({ item: state });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  router.get('/sessions/:sessionId/check-in', async (req: AuthenticatedRequest, res) => {
    const studentId = req.auth!.user.studentId;
    if (!studentId) {
      return res.status(403).json({ error: 'Student profile record not found.' });
    }
    try {
      const state = await getStudentCheckInSessionState(db, studentId, String(req.params.sessionId));
      return res.json({ item: state });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  return router;
}

export function createTeacherQrRouter(db: DbClient, wsHub?: ExamWsHub): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);
  const teacherScanLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 80,
    keyPrefix: 'teacher_qr_scan',
  });

  router.use(requireAuth, requireRole('teacher'));

  router.post('/qr/validate', teacherScanLimiter, async (req: AuthenticatedRequest, res) => {
    const teacherId = req.auth!.user.teacherId;
    if (!teacherId) {
      return res.status(403).json({ error: 'Teacher profile record not found.' });
    }
    const parsed = validateQrSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid QR payload.' });
    }
    try {
      const item = await validateTeacherQrToken(db, {
        teacherId,
        token: parsed.data.token,
        expectedExamId: parsed.data.expectedExamId,
        entryMethod: parsed.data.entryMethod,
      });
      return res.json({ item });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  router.post('/qr/authorize', teacherScanLimiter, async (req: AuthenticatedRequest, res) => {
    const teacherId = req.auth!.user.teacherId;
    if (!teacherId) {
      return res.status(403).json({ error: 'Teacher profile record not found.' });
    }
    const parsed = authorizeQrSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid authorization request.' });
    }
    try {
      const item = await authorizeTeacherQrToken(
        db,
        {
          teacherId,
          teacherProfileId: req.auth!.user.id,
          teacherName: req.auth!.user.fullName,
          token: parsed.data.token,
          expectedExamId: parsed.data.expectedExamId,
          entryMethod: parsed.data.entryMethod,
          decision: parsed.data.decision,
          reason: parsed.data.reason,
        },
        wsHub
      );
      return res.json({ item });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  router.get('/exams/:examId/check-ins', async (req: AuthenticatedRequest, res) => {
    const teacherId = req.auth!.user.teacherId;
    if (!teacherId) {
      return res.status(403).json({ error: 'Teacher profile record not found.' });
    }
    try {
      const items = await listTeacherExamCheckIns(db, teacherId, String(req.params.examId));
      return res.json({ items });
    } catch (err) {
      return handleQrError(res, err);
    }
  });

  return router;
}
