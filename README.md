<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# ExamLock

Supervised online examination platform with QR-based teacher authorization, server-controlled exam sessions, randomized assessments, and browser incident management.

View your app in AI Studio: https://ai.studio/apps/8897870d-0f8e-47c5-8a66-e3bceb9c30af

## Run Locally

**Prerequisites:** Node.js 24+ (the app uses the built-in `node:sqlite` module).

1. Install dependencies:
   `npm install`
2. (Optional) Copy [.env.example](.env.example) to `.env.local` and adjust settings. The defaults work out of the box with a local SQLite database at `./data/examlock.sqlite`; `GEMINI_API_KEY` is optional and not needed for core exams.
3. Start the app:
   `npm run dev`
4. Open <http://localhost:3000>. The first visit shows the one-time administrator setup screen.

> **Windows PowerShell note:** if `npm` is blocked by the script execution policy, use `npm.cmd` instead (for example, `npm.cmd run dev`) or run the command from Command Prompt.

### Optional sample accounts

`npm run seed` creates a development administrator plus pilot teacher and student accounts (password `ExamLockDev#2026`, or set `SEED_DEFAULT_PASSWORD`). The first-run setup screen already offers to create the pilot accounts.

### Other scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the server with Vite HMR on port 3000 |
| `npm run build` | Build the production frontend into `dist/` |
| `npm start` | Start the server (serves `dist/` when `NODE_ENV=production`) |
| `npm run lint` | Type-check with `tsc --noEmit` |
| `npm test` | Run the server test suite |
| `npm run seed` | Create development accounts |
| `npm run clean` | Remove `dist/` and `server.js` |

## Deploy on Vercel

This repository includes Vercel serverless entry points — `api/index.ts` (REST API, reached through a rewrite) and `api/ws.ts` (WebSocket endpoint) — plus a cron endpoint (`api/cron/sweep.ts`). The Vite frontend is built to `dist/`.

1. Import this GitHub repository into Vercel. The **Vite** framework preset is detected automatically.
2. Add these Environment Variables in **Project → Settings → Environment Variables**. Never commit `.env.local`; it is git-ignored.
   - `DB_DRIVER=supabase`
   - `DATABASE_URL=postgresql://postgres.<project-ref>:<password>@aws-1-<region>.pooler.supabase.com:6543/postgres` — use Supabase's IPv4 **Transaction pooler** (port `6543`) for serverless
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `SESSION_SECRET` — a strong 32+ character secret. Required in production so sessions remain valid across function instances
   - `APP_URL=https://<your-project>.vercel.app`
   - `ADMIN_BOOTSTRAP_PASSCODE` — optional
   - `CRON_SECRET` — optional; protects `/api/cron/sweep`
3. Deploy.

### Vercel notes

- `vercel.json` pins functions to the Singapore region (`sin1`) because this project's Supabase database is in `ap-southeast-1`. Change `regions` if your database or users are elsewhere.
- Do **not** use the direct `db.<project-ref>.supabase.co` host: it is IPv6-only and fails on networks without IPv6. Use the IPv4 pooler instead.
- Vercel Functions cannot use catch-all filenames like `api/[...path].ts` outside a framework router, so every `/api/*` request is rewritten to `api/index.ts` and the matched path is forwarded in a `__path` query parameter. New API routes therefore need no Vercel configuration.
- `/api/ws` has its own function (`api/ws.ts`) because rewrites are not reliably applied to WebSocket upgrades.
- WebSocket live updates are served by the same Vercel Function at `/api/ws`. Vercel may route requests to different function instances, so in-memory broadcasts are best-effort. The UI also polls (every 4s/15s) as a fallback. For guaranteed cross-instance realtime, add Redis or Supabase Realtime.
- The included Vercel Cron runs once per day (Hobby plan limit). On Pro, change `crons[0].schedule` in `vercel.json` to `*/5 * * * *`. Exam deadlines are also enforced on API requests, so the cron is a safety net.
