import type express from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  DomainError,
  createBatch,
  createClass,
  createStudent,
  createSubject,
  createTeacher,
  importStudentsCsv,
  listAuditLogs,
  listBatches,
  listClasses,
  listStudents,
  listSubjects,
  listTeachers,
  resetStudentPassword,
  resetTeacherPassword,
  updateBatch,
  updateClass,
  updateStudent,
  updateSubject,
  updateTeacher,
} from '../services/institution.ts';

const batchCreateSchema = z.object({
  name: z.string().trim().min(1, 'Batch name is required.').max(120),
  description: z.string().trim().max(400).optional(),
});

const batchUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).optional(),
  isActive: z.boolean().optional(),
});

const subjectCreateSchema = z.object({
  name: z.string().trim().min(1, 'Subject name is required.').max(120),
  code: z.string().trim().max(32).nullable().optional(),
  description: z.string().trim().max(400).optional(),
});

const subjectUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  code: z.string().trim().max(32).nullable().optional(),
  description: z.string().trim().max(400).optional(),
});

const studentCreateSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required.').max(120),
  email: z.string().trim().email('Valid email is required.').max(180),
  studentNumber: z.string().trim().min(2, 'Student ID is required.').max(64),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  batchId: z.string().nullable().optional(),
  classId: z.string().nullable().optional(),
});

const studentUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(180).optional(),
  studentNumber: z.string().trim().min(2).max(64).optional(),
  batchId: z.string().nullable().optional(),
  classId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
});

const csvImportSchema = z.object({
  csvText: z.string().min(1, 'CSV content is required.').max(500_000),
  defaultPassword: z.string().min(8, 'Default password must be at least 8 characters.').max(128),
});

const teacherCreateSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required.').max(120),
  email: z.string().trim().email('Valid email is required.').max(180),
  employeeNumber: z.string().trim().max(64).nullable().optional(),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

const teacherUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(180).optional(),
  employeeNumber: z.string().trim().max(64).nullable().optional(),
  isActive: z.boolean().optional(),
});

function handleDomainError(res: express.Response, err: unknown) {
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('Admin institution API error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
}

export function createAdminRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  // Strict server-side RBAC enforcement for every admin endpoint
  router.use(requireAuth, requireRole('admin'));

  // Batches
  router.get('/batches', async (_req, res) => {
    try {
      return res.json({ items: await listBatches(db) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/batches', async (req: AuthenticatedRequest, res) => {
    const parsed = batchCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.status(201).json({ item: await createBatch(db, req.auth!.user.id, parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/batches/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = batchUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.json({ item: await updateBatch(db, req.auth!.user.id, String(req.params.id), parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Classes
  router.get('/classes', async (_req, res) => {
    try {
      return res.json({ items: await listClasses(db) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/classes', async (req: AuthenticatedRequest, res) => {
    const parsed = batchCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.status(201).json({ item: await createClass(db, req.auth!.user.id, parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/classes/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = batchUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.json({ item: await updateClass(db, req.auth!.user.id, String(req.params.id), parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Subjects
  router.get('/subjects', async (_req, res) => {
    try {
      return res.json({ items: await listSubjects(db) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/subjects', async (req: AuthenticatedRequest, res) => {
    const parsed = subjectCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.status(201).json({ item: await createSubject(db, req.auth!.user.id, parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/subjects/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = subjectUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.json({ item: await updateSubject(db, req.auth!.user.id, String(req.params.id), parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Students
  router.get('/students', async (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : undefined;
      const status =
        req.query.status === 'active' || req.query.status === 'inactive' ? req.query.status : 'all';
      return res.json({ items: await listStudents(db, { search, batchId, status }) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/students', async (req: AuthenticatedRequest, res) => {
    const parsed = studentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      const item = await createStudent(db, req.auth!.user.id, parsed.data);
      return res.status(201).json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/students/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = studentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.json({ item: await updateStudent(db, req.auth!.user.id, String(req.params.id), parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/students/:id/reset-password', async (req: AuthenticatedRequest, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      await resetStudentPassword(db, req.auth!.user.id, String(req.params.id), parsed.data.newPassword);
      return res.json({ ok: true });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/students/import-csv', async (req: AuthenticatedRequest, res) => {
    const parsed = csvImportSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid CSV import input.' });
    }
    try {
      const result = await importStudentsCsv(
        db,
        req.auth!.user.id,
        parsed.data.csvText,
        parsed.data.defaultPassword
      );
      return res.status(result.importedCount > 0 ? 201 : 200).json(result);
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Teachers
  router.get('/teachers', async (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const status =
        req.query.status === 'active' || req.query.status === 'inactive' ? req.query.status : 'all';
      return res.json({ items: await listTeachers(db, { search, status }) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/teachers', async (req: AuthenticatedRequest, res) => {
    const parsed = teacherCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      const item = await createTeacher(db, req.auth!.user.id, parsed.data);
      return res.status(201).json({ item });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.patch('/teachers/:id', async (req: AuthenticatedRequest, res) => {
    const parsed = teacherUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      return res.json({ item: await updateTeacher(db, req.auth!.user.id, String(req.params.id), parsed.data) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  router.post('/teachers/:id/reset-password', async (req: AuthenticatedRequest, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }
    try {
      await resetTeacherPassword(db, req.auth!.user.id, String(req.params.id), parsed.data.newPassword);
      return res.json({ ok: true });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  // Audit Logs
  router.get('/audit-logs', async (req, res) => {
    try {
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
      const action = typeof req.query.action === 'string' ? req.query.action : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      return res.json({ items: await listAuditLogs(db, { limit, action, search }) });
    } catch (err) {
      return handleDomainError(res, err);
    }
  });

  return router;
}
