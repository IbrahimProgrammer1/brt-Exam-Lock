import type { NextFunction, Request, Response } from 'express';
import type { AuthUser, UserRole } from '../../shared/types.ts';
import { verifyRequestSession } from '../auth/service.ts';
import { serverConfig } from '../config.ts';
import type { DbClient } from '../db/client.ts';

export interface AuthenticatedRequest extends Request {
  auth?: {
    user: AuthUser;
    sessionId: string;
  };
}

export function createAuthMiddleware(db: DbClient) {
  const requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required.' });
      }

      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        return res.status(401).json({ error: 'Authentication token missing.' });
      }

      const verified = await verifyRequestSession(db, token, serverConfig.sessionSecret);
      if (!verified) {
        return res.status(401).json({ error: 'Invalid or expired session.' });
      }

      req.auth = verified;
      return next();
    } catch (err) {
      console.error('Auth middleware error:', err);
      return res.status(500).json({ error: 'Authentication verification failed.' });
    }
  };

  const requireRole = (...allowedRoles: UserRole[]) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.auth) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (!allowedRoles.includes(req.auth.user.role)) {
        return res.status(403).json({
          error: 'Access forbidden for your account role.',
        });
      }
      return next();
    };
  };

  return { requireAuth, requireRole };
}
