import http from 'node:http';
import { createApiApp } from './app.ts';
import { createConfiguredDatabase } from './db/factory.ts';
import { attachExamWebSocketServer } from './ws.ts';

/**
 * Builds the HTTP server used by the Vercel Functions in `api/`.
 *
 * Vercel reuses warm function instances, so the database connection (and the
 * idempotent migrations it runs) is created once per instance.
 */
export async function createVercelServer(): Promise<http.Server> {
  const db = await createConfiguredDatabase();

  const server = http.createServer();
  const wsHub = attachExamWebSocketServer(server, db);
  const app = createApiApp(db, wsHub);

  // All /api/* requests are rewritten to /api by vercel.json, which forwards the
  // matched path in the __path query parameter. Rebuild the original URL so
  // Express sees the same paths it handles in local development.
  server.on('request', (req, res) => {
    const rawUrl = req.url ?? '/';
    const parsed = new URL(rawUrl, 'http://localhost');
    const forwardedPath = parsed.searchParams.get('__path');

    if (forwardedPath !== null) {
      parsed.searchParams.delete('__path');
      const query = parsed.searchParams.toString();
      const pathPart = forwardedPath.replace(/^\/+/, '');
      req.url = `/api${pathPart ? `/${pathPart}` : ''}${query ? `?${query}` : ''}`;
    } else if (!rawUrl.startsWith('/api')) {
      req.url = `/api${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    }

    app(req, res);
  });

  return server;
}
