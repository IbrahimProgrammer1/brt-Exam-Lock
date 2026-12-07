import type { IncomingMessage, ServerResponse } from 'node:http';
import { createConfiguredDatabase } from '../../src/server/db/factory.ts';
import { sweepExpiredExamSessions } from '../../src/server/services/examEngine.ts';
import { detectAndRecordStaleHeartbeats } from '../../src/server/services/monitoring.ts';

// Vercel Cron invokes this endpoint. Keep one database connection per warm instance.
let dbPromise: ReturnType<typeof createConfiguredDatabase> | null = null;
function getDb() {
  dbPromise ??= createConfiguredDatabase();
  return dbPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    res.statusCode = 401;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  try {
    const db = await getDb();
    const expired = await sweepExpiredExamSessions(db);
    const stale = await detectAndRecordStaleHeartbeats(db);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, expired, stale, at: new Date().toISOString() }));
  } catch (err) {
    console.error('Cron sweep failed:', err);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'Sweep failed' }));
  }
}
