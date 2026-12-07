import http from 'node:http';
import { createApiApp } from '../src/server/app.ts';
import { createConfiguredDatabase } from '../src/server/db/factory.ts';
import { attachExamWebSocketServer } from '../src/server/ws.ts';

// Vercel reuses a warm function instance, so initialize the database (and run the
// idempotent migrations) only once per instance.
const db = await createConfiguredDatabase();

const server = http.createServer();
const wsHub = attachExamWebSocketServer(server, db);
const app = createApiApp(db, wsHub);

// Vercel mounts this catch-all function under /api. Normalize defensively so
// Express always sees the /api prefix, even if the platform strips it.
server.on('request', (req, res) => {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }
  app(req, res);
});

// Exporting the HTTP server lets Vercel handle both normal requests and
// WebSocket upgrades (wss://<domain>/api/ws).
export default server;
