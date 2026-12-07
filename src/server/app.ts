import express, { type Express } from 'express';
import type { DbClient } from './db/client.ts';
import { createAdminRouter } from './routes/admin.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createExamEngineRouter } from './routes/examEngine.ts';
import {
  createAdminExamsRouter,
  createStudentExamsRouter,
  createTeacherExamsRouter,
} from './routes/exams.ts';
import {
  createStudentMonitoringRouter,
  createTeacherMonitoringRouter,
} from './routes/monitoring.ts';
import { createStudentQrRouter, createTeacherQrRouter } from './routes/qrCheckIn.ts';
import { createQuestionBankRouter } from './routes/questionBank.ts';
import {
  createAdminResultsRouter,
  createStudentResultsRouter,
  createTeacherGradingRouter,
} from './routes/results.ts';
import type { ExamWsHub } from './ws.ts';

export function createApiApp(db: DbClient, wsHub?: ExamWsHub): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.use('/api', createAuthRouter(db));
  app.use('/api', createExamEngineRouter(db, wsHub));
  app.use('/api', createStudentMonitoringRouter(db, wsHub));
  app.use('/api/admin', createAdminRouter(db));
  app.use('/api/admin', createQuestionBankRouter(db));
  app.use('/api/admin', createAdminExamsRouter(db));
  app.use('/api/admin', createAdminResultsRouter(db));
  app.use('/api/teacher', createTeacherExamsRouter(db));
  app.use('/api/teacher', createTeacherQrRouter(db, wsHub));
  app.use('/api/teacher', createTeacherMonitoringRouter(db));
  app.use('/api/teacher', createTeacherGradingRouter(db));
  app.use('/api/student', createStudentExamsRouter(db));
  app.use('/api/student', createStudentQrRouter(db, wsHub));
  app.use('/api/student', createStudentResultsRouter(db));

  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}
