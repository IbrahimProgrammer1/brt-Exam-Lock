import { Router } from 'express';
import { z } from 'zod';
import {
  AuthError,
  bootstrapInitialAdmin,
  changeUserPassword,
  getAuthStatus,
  getRoleOverview,
  loginWithPassword,
  logoutSession,
  requestPasswordReset,
} from '../auth/service.ts';
import { serverConfig } from '../config.ts';
import type { DbClient } from '../db/client.ts';
import { checkSupabaseRestReachable } from '../db/factory.ts';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';

const bootstrapSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required.').max(120),
  email: z.string().trim().email('Valid email address is required.').max(180),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  bootstrapPasscode: z.string().optional(),
  createSampleAccounts: z.boolean().optional().default(false),
  samplePassword: z.string().min(8).max(128).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email address is required.').max(180),
  password: z.string().min(1, 'Password is required.').max(128),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Valid email address is required.').max(180),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
});

export function createAuthRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  const authRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'auth',
  });

  router.get('/health', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      const supabaseRest = await checkSupabaseRestReachable();
      return res.json({
        status: 'ok',
        dbDriver: serverConfig.dbDriver,
        dialect: db.dialect,
        supabaseConfigured: supabaseRest.configured,
        supabaseReachable: supabaseRest.reachable,
      });
    } catch {
      return res.status(503).json({ status: 'unavailable' });
    }
  });

  router.get('/auth/status', async (_req, res) => {
    try {
      return res.json(await getAuthStatus(db));
    } catch (err) {
      console.error('Auth status error:', err);
      return res.status(500).json({ error: 'Unable to check initialization status.' });
    }
  });

  router.post('/auth/bootstrap', authRateLimit, async (req, res) => {
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
    }

    try {
      const result = await bootstrapInitialAdmin(db, parsed.data, serverConfig.sessionSecret);
      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error('Bootstrap error:', err);
      return res.status(500).json({ error: 'Unable to initialize administrator account.' });
    }
  });

  router.post('/auth/login', authRateLimit, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials format.' });
    }

    try {
      const result = await loginWithPassword(
        db,
        parsed.data.email,
        parsed.data.password,
        serverConfig.sessionSecret,
        {
          userAgent: req.get('user-agent'),
          ipAddress: req.ip,
        }
      );
      return res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error('Login error:', err);
      return res.status(500).json({ error: 'Authentication service failed.' });
    }
  });

  router.post('/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.auth) {
        await logoutSession(db, req.auth.sessionId, req.auth.user.id);
      }
      return res.json({ ok: true });
    } catch (err) {
      console.error('Logout error:', err);
      return res.status(500).json({ error: 'Unable to sign out.' });
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    return res.json({ user: req.auth!.user });
  });

  router.post('/auth/forgot-password', authRateLimit, async (req, res) => {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid email address.' });
    }
    try {
      await requestPasswordReset(db, parsed.data.email);
      return res.json({
        ok: true,
        message:
          'If an active account matches that email, the reset request has been logged for your institution administrator.',
      });
    } catch (err) {
      console.error('Forgot password error:', err);
      return res.status(500).json({ error: 'Unable to log password reset request.' });
    }
  });

  router.post('/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password input.' });
    }

    try {
      await changeUserPassword(
        db,
        req.auth!.user.id,
        parsed.data.currentPassword,
        parsed.data.newPassword
      );
      return res.json({ ok: true });
    } catch (err) {
      if (err instanceof AuthError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error('Password change error:', err);
      return res.status(500).json({ error: 'Unable to update password.' });
    }
  });

  // Role-scoped Phase 1 Overview endpoints (verified server-side RBAC)
  router.get('/admin/overview', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    try {
      return res.json(await getRoleOverview(db, req.auth!.user));
    } catch (err) {
      console.error('Admin overview error:', err);
      return res.status(500).json({ error: 'Unable to load administrator overview.' });
    }
  });

  router.get('/teacher/overview', requireAuth, requireRole('teacher'), async (req: AuthenticatedRequest, res) => {
    try {
      return res.json(await getRoleOverview(db, req.auth!.user));
    } catch (err) {
      console.error('Teacher overview error:', err);
      return res.status(500).json({ error: 'Unable to load teacher overview.' });
    }
  });

  router.get('/student/overview', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res) => {
    try {
      return res.json(await getRoleOverview(db, req.auth!.user));
    } catch (err) {
      console.error('Student overview error:', err);
      return res.status(500).json({ error: 'Unable to load student overview.' });
    }
  });

  return router;
}
