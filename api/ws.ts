import { createVercelServer } from '../src/server/vercelServer.ts';

// Dedicated WebSocket endpoint (wss://<domain>/api/ws). Keeping it as its own
// function guarantees Vercel routes the upgrade to a Node.js function instead of
// relying on a rewrite, which does not always apply to WebSocket upgrades.
export default await createVercelServer();
