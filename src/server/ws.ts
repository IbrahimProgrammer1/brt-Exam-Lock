import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsServerEvent } from '../shared/types.ts';
import { verifyRequestSession } from './auth/service.ts';
import { serverConfig } from './config.ts';
import type { DbClient } from './db/client.ts';

interface AuthenticatedClient {
  ws: WebSocket;
  profileId: string;
  role: 'admin' | 'teacher' | 'student';
  teacherId: string | null;
  studentId: string | null;
}

export interface ExamWsHub {
  notifyProfile(profileId: string, event: WsServerEvent): void;
  notifyExamTeachers(examId: string, event: WsServerEvent): Promise<void>;
  close(): Promise<void>;
}

export function attachExamWebSocketServer(
  httpServer: http.Server,
  db: DbClient,
  sessionSecret: string = serverConfig.sessionSecret
): ExamWsHub {
  const wss = new WebSocketServer({ noServer: true });
  const clientsByProfile = new Map<string, Set<AuthenticatedClient>>();

  function registerClient(client: AuthenticatedClient) {
    let set = clientsByProfile.get(client.profileId);
    if (!set) {
      set = new Set();
      clientsByProfile.set(client.profileId, set);
    }
    set.add(client);
  }

  function unregisterClient(client: AuthenticatedClient) {
    const set = clientsByProfile.get(client.profileId);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      clientsByProfile.delete(client.profileId);
    }
  }

  function sendJson(ws: WebSocket, payload: WsServerEvent) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      // On Vercel, the /api/:path* rewrite forwards the matched path in __path.
      const forwardedPath = reqUrl.searchParams.get('__path');
      const pathname = forwardedPath
        ? `/api/${forwardedPath.replace(/^\/+/, '')}`
        : reqUrl.pathname;
      // "/ws" is used by the local server; "/api/ws" is the Vercel Function path.
      if (pathname === '/ws' || pathname === '/api/ws') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    let authedClient: AuthenticatedClient | null = null;
    sendJson(ws, { type: 'ws:connected', timestamp: new Date().toISOString() });

    // Require client to authenticate within 10 seconds using Bearer token message
    const authTimer = setTimeout(() => {
      if (!authedClient && ws.readyState === WebSocket.OPEN) {
        sendJson(ws, { type: 'ws:error', message: 'Authentication timeout.' });
        ws.close(4001, 'Authentication timeout');
      }
    }, 10_000);

    ws.on('message', async (raw) => {
      if (raw.toString().length > 8192) {
        return;
      }
      let msg: { type?: string; token?: string };
      try {
        msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
      } catch {
        return;
      }

      if (msg.type === 'ws:auth' && typeof msg.token === 'string') {
        try {
          const verified = await verifyRequestSession(db, msg.token.trim(), sessionSecret);
          if (!verified) {
            sendJson(ws, { type: 'ws:error', message: 'Invalid or expired session token.' });
            ws.close(4003, 'Unauthorized');
            return;
          }
          clearTimeout(authTimer);
          if (authedClient) {
            unregisterClient(authedClient);
          }
          authedClient = {
            ws,
            profileId: verified.user.id,
            role: verified.user.role,
            teacherId: verified.user.teacherId ?? null,
            studentId: verified.user.studentId ?? null,
          };
          registerClient(authedClient);
          sendJson(ws, {
            type: 'ws:authenticated',
            userId: verified.user.id,
            role: verified.user.role,
            serverNow: new Date().toISOString(),
          });
        } catch (err) {
          console.error('WebSocket auth error:', err);
          if (ws.readyState === WebSocket.OPEN) {
            sendJson(ws, { type: 'ws:error', message: 'Authentication service unavailable.' });
            ws.close(4003, 'Unauthorized');
          }
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (authedClient) {
        unregisterClient(authedClient);
        authedClient = null;
      }
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      if (authedClient) {
        unregisterClient(authedClient);
        authedClient = null;
      }
    });
  });

  return {
    notifyProfile(profileId: string, event: WsServerEvent) {
      const set = clientsByProfile.get(profileId);
      if (!set) return;
      for (const client of set) {
        sendJson(client.ws, event);
      }
    },

    async notifyExamTeachers(examId: string, event: WsServerEvent) {
      const rows = await db.all<{ profile_id: string }>(
        `SELECT t.profile_id
         FROM teacher_exam_assignments tea
         JOIN teachers t ON t.id = tea.teacher_id
         JOIN profiles p ON p.id = t.profile_id AND p.is_active = TRUE
         WHERE tea.exam_id = ?`,
        examId
      );

      for (const row of rows) {
        this.notifyProfile(row.profile_id, event);
      }
    },

    close(): Promise<void> {
      for (const client of wss.clients) {
        try {
          client.close();
        } catch {
          // ignore
        }
      }
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}
