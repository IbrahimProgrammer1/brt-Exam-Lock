import { createVercelServer } from '../src/server/vercelServer.ts';

// Exported as an `http.Server` so Vercel can serve both HTTP requests and
// WebSocket upgrades. `vercel.json` rewrites /api/* to this function.
export default await createVercelServer();
