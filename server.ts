import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiApp } from './src/server/app.ts';
import { serverConfig } from './src/server/config.ts';
import { createConfiguredDatabase } from './src/server/db/factory.ts';
import { sweepExpiredExamSessions } from './src/server/services/examEngine.ts';
import { detectAndRecordStaleHeartbeats } from './src/server/services/monitoring.ts';
import { attachExamWebSocketServer } from './src/server/ws.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const db = await createConfiguredDatabase();
  const httpServer = http.createServer();
  const wsHub = attachExamWebSocketServer(httpServer, db);
  const app = createApiApp(db, wsHub);

  // Periodic server-authoritative deadline auto-submission and stale-heartbeat detection
  await sweepExpiredExamSessions(db, wsHub);
  await detectAndRecordStaleHeartbeats(db, wsHub);
  const sweepTimer = setInterval(() => {
    Promise.all([
      sweepExpiredExamSessions(db, wsHub),
      detectAndRecordStaleHeartbeats(db, wsHub),
    ]).catch((err) => {
      console.error('Background monitor sweep error:', err);
    });
  }, 15_000);
  sweepTimer.unref();

  if (serverConfig.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('request', app);

  httpServer.listen(serverConfig.port, '0.0.0.0', () => {
    console.log(
      `ExamLock server listening on http://0.0.0.0:${serverConfig.port} (db: ${serverConfig.dbDriver})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start ExamLock server:', err);
  process.exit(1);
});
