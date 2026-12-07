import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { ExamEngineError } from '../services/examEngine.ts';
import { DomainError } from '../services/institution.ts';
import {
  acknowledgeTeacherIncident,
  getTeacherExamMonitorSnapshot,
  recordStudentHeartbeat,
  recordStudentIncident,
} from '../services/monitoring.ts';
import type { ExamWsHub } from '../ws.ts';

const studentIncidentSchema = z.object({
  eventType: z.enum([
    'FULLSCREEN_EXIT',
    'PAGE_HIDDEN',
    'WINDOW_BLUR',
    'CONNECTION_INTERRUPTION',
    'UNUSUAL_SESSION_RECONNECT',
  ]),
  metadata: z
    .record(z.string().max(64), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
    .optional(),
});

const acknowledgeIncidentSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

function handleMonitoringError(res: express.Response, err: unknown) {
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
  console.error('Monitoring API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createStudentMonitoringRouter(db: DbClient, wsHub?: ExamWsHub): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const heartbeatLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'exam_heartbeat',
  });

  const incidentLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    keyPrefix: 'exam_incident',
  });

  router.post(
    '/sessions/:sessionId/heartbeat',
    requireAuth,
    requireRole('student'),
    heartbeatLimiter,
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      try {
        const item = await recordStudentHeartbeat(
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
        return handleMonitoringError(res, err);
      }
    }
  );

  router.post(
    '/sessions/:sessionId/incidents',
    requireAuth,
    requireRole('student'),
    incidentLimiter,
    async (req: AuthenticatedRequest, res) => {
      const studentId = req.auth!.user.studentId;
      if (!studentId) {
        return res.status(403).json({ error: 'Student profile record not found.' });
      }
      const parsed = studentIncidentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid monitoring event payload.',
        });
      }
      try {
        const item = await recordStudentIncident(
          db,
          {
            studentId,
            actorProfileId: req.auth!.user.id,
            sessionId: String(req.params.sessionId),
            eventType: parsed.data.eventType,
            metadata: parsed.data.metadata,
          },
          wsHub
        );
        return res.status(item.recorded ? 201 : 200).json({ item });
      } catch (err) {
        return handleMonitoringError(res, err);
      }
    }
  );

  return router;
}

export function createTeacherMonitoringRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const reviewLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'teacher_incident_review',
  });

  router.get(
    '/exams/:examId/monitor',
    requireAuth,
    requireRole('teacher'),
    async (req: AuthenticatedRequest, res) => {
      const teacherId = req.auth!.user.teacherId;
      if (!teacherId) {
        return res.status(403).json({ error: 'Teacher profile record not found.' });
      }
      try {
        const item = await getTeacherExamMonitorSnapshot(db, {
          teacherId,
          examId: String(req.params.examId),
        });
        return res.json({ item });
      } catch (err) {
        return handleMonitoringError(res, err);
      }
    }
  );

  router.post(
    '/incidents/:incidentId/acknowledge',
    requireAuth,
    requireRole('teacher'),
    reviewLimiter,
    async (req: AuthenticatedRequest, res) => {
      const teacherId = req.auth!.user.teacherId;
      if (!teacherId) {
        return res.status(403).json({ error: 'Teacher profile record not found.' });
      }
      const parsed = acknowledgeIncidentSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid acknowledgement note.',
        });
      }
      try {
        const item = await acknowledgeTeacherIncident(db, {
          teacherId,
          teacherProfileId: req.auth!.user.id,
          incidentId: String(req.params.incidentId),
          note: parsed.data.note,
        });
        return res.json({ item });
      } catch (err) {
        return handleMonitoringError(res, err);
      }
    }
  );

  return router;
}
