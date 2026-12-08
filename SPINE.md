# ExamLock — Development Spine

## 1. Project identity
- Project: ExamLock
- Specification: `ExamLock_Product_Requirements_and_Technical_Specification__2__6ac0370a.md` (and prompt specification v1.0)
- Current overall status: In progress (Phases 1–9 complete; Phase 10 lockdown hardening implemented)
- Current phase: Phase 10 — Security hardening, testing, documentation, and deployment (In progress)
- Current milestone: Phase 10 lockdown v2 — leaving fullscreen or hiding the examination tab terminates the attempt server-side (`TERMINATED`) and forces a fresh invigilator QR scan to retry
- Last updated: 2026-12-08
- Current branch: `main`
- Last known-good commit/checkpoint: Lockdown v2 (Entry 014); previous verified baseline Lockdown v1 `72aa7c5` (Entry 013)

## 2. Current project state
- What is working:
  - Phase 1 Auth, RBAC, and Role Portals (`admin`, `teacher`, `student`).
  - Phase 2 Institution Management (Students, CSV Import, Teachers, Batches/Classes/Subjects, Audit Logs, live Admin Overview).
  - Phase 3 Question Bank:
    - Subject-linked Question Bank CRUD (`list`, `create`, `update`, safe `delete`) with per-status question counters.
    - Question CRUD supporting `mcq_single`, `mcq_multi` (`exact_match` / `partial_credit`), `short_text`, and `long_text`, plus `topic`, `code_block`, validated `media_url`, `difficulty`, `marks`, `negative_marks`, `shuffle_options`, and `explanation`.
    - Question status lifecycle (`draft`, `published`, `archived`), historical-attempt delete/mutation protection, and audit logging.
    - Strict server-side `toStudentQuestionProjection` and `/api/admin/questions/:id/student-preview` endpoint ensuring answer keys, rubrics, and explanations are stripped from student payloads.
    - Admin Question Banks UI (`src/pages/admin/QuestionBanksPage.tsx`) with filters, dynamic option editor, and live Student Question Preview modal.
  - Phase 4 Examination Management:
    - Admin Exam CRUD (`list`, `getDetail`, `create`, `update`, `delete`) linked to Subjects & Question Banks with schedule window, duration, marks/passing marks, question count, randomization, previous-navigation rule, manual QR fallback toggle, result release schedule, and configurable violation policy (`warningThreshold`, `suspendThreshold`, `requireFullscreen`).
    - Exam status lifecycle (`draft`, `scheduled`, `active`, `completed`, `archived`) validating published question availability, open closing time, and assigned batches/students before activation, plus structural mutation/delete guards once sessions exist.
    - Transactional Batch, direct Student, and Teacher (`canSuspend`/`canResume`) assignments via `/api/admin/exams/:id/assignments`.
    - Role-scoped Teacher (`GET /api/teacher/exams`) and Student (`GET /api/student/exams`, `GET /api/student/exams/:examId`) endpoints and UI views in `RoleViews.tsx` strictly blocking draft/archived exams and unassigned students.
  - Phase 5 QR Check-In & Teacher Scanner:
    - Cryptographically random QR token issuance (`generateOpaqueToken(32)`) storing strictly SHA-256 hashes in `qr_tokens.token_hash` with 120s TTL, automatic prior-token invalidation on refresh, and per-user rate limiting.
    - Student QR Check-In view (`src/pages/student/QrCheckInView.tsx`) rendering high-contrast QR code via `qrcode`, server-offset-synced countdown timer, `Refresh QR Code` button, conditional manual fallback token box (only if exam enables `allowManualQrFallback`), live WebSocket `session:updated` listener (`src/hooks/useExamSocket.ts`), and 4s polling fallback.
    - Mobile-first Teacher QR Scanner (`src/pages/teacher/QrScannerView.tsx`) using `html5-qrcode` with rear-camera preference, `torchFeature()` toggle when supported, conditional manual fallback verification, explicit **Student Verification Panel** requiring **Authorize Student** / **Decline** confirmation, and live WebSocket-updated Examination Check-In Queue.
    - Authenticated `/ws` WebSocket hub (`src/server/ws.ts`) authenticating via initial `{ type: 'ws:auth', token }` frame (never via URL query string) and transactional `BEGIN IMMEDIATE` + conditional `UPDATE qr_tokens ... WHERE redeemed_at IS NULL` single-use atomic redemption in `src/server/services/qrCheckIn.ts`.
  - Phase 6 Examination Engine:
    - Server-authoritative exam lifecycle in `src/server/services/examEngine.ts` and `src/server/routes/examEngine.ts`: `POST /api/exams/:examId/start` verifying `AUTHORIZED` status, active exam schedule window, and `starts_at` / `ends_at = min(started_at + duration, available_until)`.
    - Cryptographically unbiased question selection and per-attempt persistence in `attempt_questions` (`src/server/services/examScoring.ts`), persisting `display_order` and `option_order_json` across reloads without ever leaking answer keys or grading explanations.
    - Optimistic versioned autosave (`PUT /api/sessions/:sessionId/answers/:questionId`) enforcing strict `student_id` ownership, `409 STALE_VERSION` / `DEADLINE_PASSED` / `SESSION_SUSPENDED` / `SESSION_CLOSED` locks, and transactional commit-before-reject auto-submission on expired writes.
    - Idempotent submission (`POST /api/sessions/:sessionId/submit`) and 15-second background + pre-read deadline expiration sweep (`sweepExpiredExamSessions`), paired with immediate objective MCQ grading (`exact_match`, `partial_credit`, negative marking clamped `>= 0`, `pending_review` when descriptive answers exist) into `exam_results`.
    - Distraction-free student interface (`src/pages/student/ExamSessionView.tsx`) outside `AppShell` with server-offset countdown timer, Question Navigator (enforcing `allowPreviousNavigation`), `localStorage` offline draft queue with reconnect flush, desktop/mobile save status indicator, Submit Confirmation modal, and Submission Confirmation view.
  - Phase 7 Browser Monitoring & Incidents:
    - Pure monitoring policy module (`src/server/services/monitoringPolicy.ts`) with penalty-event classification (`FULLSCREEN_EXIT`, `PAGE_HIDDEN`, `WINDOW_BLUR`), non-penalty reliability isolation (`CONNECTION_INTERRUPTION`, `HEARTBEAT_MISSED`), 10s same-type cooldown, 4s `WINDOW_BLUR`-after-`PAGE_HIDDEN` suppression, configurable `warningThreshold`/`suspendThreshold` evaluation, and 45s heartbeat staleness computation.
    - Server-side monitoring service & routes (`src/server/services/monitoring.ts`, `src/server/routes/monitoring.ts`) implementing ownership-verified, rate-limited `POST /api/sessions/:sessionId/heartbeat` and `POST /api/sessions/:sessionId/incidents` (strictly rejecting teacher/system event spoofing), atomic server-authoritative `SUSPENDED` transition preserving saved answers and original `ends_at`, background + pre-read `HEARTBEAT_MISSED` detection, teacher-assigned `GET /api/teacher/exams/:examId/monitor`, and `POST /api/teacher/incidents/:incidentId/acknowledge` with audit logs (`STUDENT_SESSION_AUTO_SUSPEND`, `TEACHER_INCIDENT_ACKNOWLEDGE`).
    - WebSocket real-time events (`incident:recorded`, `monitor:heartbeat`, `session:updated`, `checkin:updated`) emitted to assigned exam teachers and candidates.
    - Student Exam Session monitoring UX (`src/pages/student/ExamSessionView.tsx`) featuring a non-blocking user-initiated **Enter Fullscreen** prompt with honest browser fallback copy, visible `Browser Activity Warning` banner, transparent **Session Monitoring Disclosure** card (explicitly stating no webcam, microphone, or keylogging is used and internet drops do not penalize), cautious 2.5s blur debounce, `visibilitychange`/`fullscreenchange`/`online`/`offline` tracking, 20s heartbeat loop, and Suspension Reason display.
    - Teacher Live Session Monitor (`src/pages/teacher/MonitoringView.tsx` at `/teacher/incidents`) with 6-metric KPI strip, exam selector, search/state tabs (`All`, `In Progress`, `Stale`, `Suspended`, `Check-In / Auth`, `Submitted`), candidate heartbeat staleness & strike counters, chronological Incident Log Timeline, candidate log filtering, and instant incident acknowledgement.
  - Phase 8 Suspension, Teacher Reauthorization & Resumption:
    - Enforced full session state machine (`PENDING_AUTHORIZATION`, `AUTHORIZED`, `IN_PROGRESS`, `SUSPENDED`, `RESUME_PENDING`, `SUBMITTED`, `AUTO_SUBMITTED`, `EXPIRED`, `CANCELLED`), blocking answer writes (`409`) while preserving saved answers and original `ends_at`.
    - Student Suspended Screen with saved-answer assurance, invigilator guidance, and `RE_ENTRY` QR token generation, paired with Teacher manual suspend (`POST /api/sessions/:sessionId/suspend`), re-entry QR verification, and `POST /api/sessions/:sessionId/resume` approval/rejection with mandatory invigilation notes and audit logs.
  - Phase 9 Results, Grading & Reporting:
    - Database migration `supabase/migrations/0002_grading_release_and_explanations.sql` and automatic SQLite migration in `src/server/db/sqlite.ts` adding `exams.show_explanations` and `descriptive_grades` (`UNIQUE(session_id, question_id)`).
    - Transactional grading, release, and CSV reporting services (`src/server/services/results.ts`) & role-scoped routers (`src/server/routes/results.ts`) supporting Teacher/Admin Descriptive Grading Queues (`short_text`/`long_text` with reference answer & rubric comparison), range-validated marks (`0..maxMarks`), automatic `exam_results` total & pass/fail recomputation, exam Release/Withhold + `showExplanations` + `resultReleaseAt` controls, strictly release-gated & ownership-scoped Student Results endpoints, and RFC-4180 formula-sanitized CSV exports (`results.csv`, `incidents.csv`, `audit-logs.csv`) with full audit logging.
    - Admin Results & Reports console (`src/pages/admin/ResultsReportsPage.tsx`), Teacher Descriptive Grading Queue (`src/pages/teacher/GradingQueueView.tsx` via shared `src/components/DescriptiveGradingPanel.tsx`), Exam explanation policy toggle (`src/pages/admin/ExamsPage.tsx`), and Student Results Portal (`src/pages/student/StudentResultsView.tsx`).
  - Phase 10 Lockdown hardening v2 (termination instead of suspension):
    - New `TERMINATED` session status with `terminated_at` / `termination_reason` columns (SQLite rebuild migration + `supabase/migrations/0004_session_termination_lockdown.sql`).
    - `FULLSCREEN_EXIT` and `PAGE_HIDDEN` now atomically terminate an `IN_PROGRESS` attempt (status `TERMINATED`, `STUDENT_SESSION_AUTO_TERMINATE` audit log, WebSocket `incident:recorded` + `checkin:updated`), while `WINDOW_BLUR` remains a logged/warned false-positive-safe signal.
    - Student client blocks all answering immediately, retries the close request while offline, marks a `sessionStorage` breach flag so a reload cannot restore the attempt, and redirects to `/student/check-in/:examId?closed=fullscreen`.
    - `createOrGetStudentCheckIn` deliberately ignores `TERMINATED` sessions so only a fresh teacher QR authorization creates a new attempt; `start`/`save`/`submit` reject terminated sessions (`SESSION_TERMINATED` / `SESSION_CLOSED`).
    - Teacher monitor adds `Terminated (lockdown)` status, terminated counts, and a combined `Closed` KPI/filter.
- What is partially working:
  - Supabase live connection adapter (PostgreSQL migrations written; awaiting owner's Supabase keys at the end).
- What is not implemented:
  - Phase 10 (Comprehensive Section 20 test/concurrency suite, ~100-student load benchmark, and final operational/security documentation).
- Known bugs:
  - None.
- Current blockers:
  - Supabase credentials will be provided by user at the end ("paste the key at last").
- Important environment/setup notes (never include secrets):
  - Runtime uses port `3000`, `DB_DRIVER=sqlite` (`./data/examlock.sqlite` holds user's active instance).

## 3. Current next step
- Exact next task: Continue Phase 10 — complete the Section 20 test/concurrency suite, ~100-student load benchmark, desktop/mobile E2E verification (including the new lockdown-termination and fresh-QR-retry flow), and final documentation (`SECURITY.md`, `DATABASE_SCHEMA.md`, `EXAM_WORKFLOW.md`, `TESTING.md`, `DEPLOYMENT.md`, `README.md`).
- Why this is next: Phases 1–9 are complete and lockdown v2 (Entry 014) is deployed; the remaining Phase 10 work validates Section 20 coverage, concurrency capacity, and production readiness.
- Files or systems expected to change:
  - `src/server/**` (Section 20 / load benchmark tests), `SECURITY.md`, `DATABASE_SCHEMA.md`, `EXAM_WORKFLOW.md`, `TESTING.md`, `DEPLOYMENT.md`, `README.md`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
- Acceptance criteria:
  - All 20 Section 20 critical test scenarios pass, ~100 concurrent simulated student benchmark metrics are verified, desktop & mobile E2E passes cleanly, and all deployment/security/schema documentation is complete.
- Tests required before marking complete:
  - Automated unit, integration, concurrency (~100 simulated students), and full Playwright E2E regression run.

## 4. Chronological development history

### Entry 001 — 2026-12-05 — Phase 0 repository inspection and planning baseline
**Phase / milestone:** Phase 0 — Repository inspection and planning
**Objective:** Inspect existing repository, verify runtime tools, read the full ExamLock specification, and establish `SPINE.md`, `IMPLEMENTATION_PLAN.md`, `ARCHITECTURE.md`, `.env.example`, and app metadata before writing application code.
**Starting state:** Fresh AI Studio React + Vite + Tailwind v4 + Express template (`src/App.tsx` empty `<div></div>`, `metadata.json` blank, no `server.ts`, no `.git` repository, no database credentials).
**Work completed:**
- Inspected workspace root, `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `metadata.json`, `.env.example`, and `src/`.
- Verified Node runtime (`v22.23.5`), npm (`10.9.9`), built-in `node:sqlite` availability, and `playwright-cli` availability.
- Verified that `.git` is not initialized in `/app/applet`.
- Read complete ExamLock Product Requirements & Technical Specification (`ExamLock_Product_Requirements_and_Technical_Specification__2__6ac0370a.md`).
- Updated `metadata.json` and `index.html` title/meta tags to ExamLock.
- Documented baseline environment variables in `.env.example`.
- Created `SPINE.md`, `IMPLEMENTATION_PLAN.md`, and `ARCHITECTURE.md`.
**Files created:**
- `SPINE.md`
- `IMPLEMENTATION_PLAN.md`
- `ARCHITECTURE.md`
**Files modified:**
- `metadata.json`
- `index.html`
- `.env.example`
**Database migrations or schema changes:**
- None (planning phase only).
**Problems encountered:**
- Specification recommends Next.js App Router + Supabase PostgreSQL + Supabase Auth + Realtime, whereas the initialized workspace is Vite 8 + React 19 + Express 4 without Supabase credentials or `.git`.
- `view_file` on `/public/assets/aistudio/ExamLock_...md` initially returned not-found on the exact tool call, resolved by verifying file presence via `list_dir` and shell check and reading the full specification provided in the prompt/file.
**Investigation and root cause:**
- AI Studio provisioned the Vite + React + Express full-stack container template (port 3000). Rewriting to Next.js would conflict with AI Studio's Vite build/preview pipeline.
**Solution implemented:**
- Designed a unified Vite + React 19 + Express (`server.ts`) + WebSocket architecture that preserves 100% of the specification's API boundaries, security invariants, and PostgreSQL/RLS data model while surfacing the database/auth adapter choice to the project owner before Phase 1 coding.
**Verification performed:**
- Commands/tests run:
  - `git status && node -v && npm -v` -> Exit 128 (`not a git repository`); Node `v22.23.5`, npm `10.9.9`.
  - `node -e "import('node:sqlite').then(m => console.log('node:sqlite:', Object.keys(m)))"` -> Confirmed `DatabaseSync`, `StatementSync`.
  - `which playwright-cli` -> `/usr/local/bin/playwright-cli`.
- Results: Runtime environment verified; no build or app tests run yet (no app code written).
- Manual checks: Confirmed all initial template files intact.
**Remaining issues or limitations:**
- Awaiting project owner confirmation on persistence backend (`sqlite` runtime + Supabase SQL migrations vs. external Supabase credentials vs. Cloud SQL) and optional `git init`.
**Checkpoint / commit:**
- Phase 0 documentation baseline (no Git commit; Git not yet initialized).
**Next step:**
- Obtain architectural confirmation from user (if answered) and implement Phase 1 (Foundation, Server, Database Schema, Auth, RBAC, and Protected Routes).

### Entry 002 — 2026-12-05 — Phase 1 foundation, database schema, authentication, and RBAC
**Phase / milestone:** Phase 1 — Foundation and authentication
**Objective:** Implement Express `server.ts`, initial PostgreSQL/RLS + SQLite database schema, `scrypt` + HMAC session authentication, one-time initial admin bootstrap, server-side RBAC middleware, protected React role shells, and verification tests.
**Starting state:** Phase 0 documentation baseline complete; user instructed "Start building I will paste the key at last".
**Work completed:**
- Installed dependencies: `zod`, `qrcode`, `@types/qrcode`, `html5-qrcode`, `ws`, `@types/ws`, `@supabase/supabase-js`.
- Updated `package.json` (`dev`, `start`, `seed`, `test` scripts), `.gitignore`, `index.html` (academic fonts), and `src/index.css`.
- Created `supabase/migrations/0001_initial_schema.sql` with full PostgreSQL schema, constraints, partial unique active-session index, and RLS policies.
- Created `src/server/db/sqlite.ts` (`node:sqlite` WAL mode, FK constraints, transaction helper), `src/server/db/audit.ts`, and `src/server/db/seed.ts`.
- Created `src/server/config.ts`, `src/server/auth/crypto.ts`, `src/server/auth/service.ts`, `src/server/middleware/auth.ts`, `src/server/middleware/rateLimit.ts`, `src/server/routes/auth.ts`, `src/server/app.ts`, and `server.ts`.
- Created `src/shared/types.ts`, `src/context/AuthContext.tsx`, `src/components/AppShell.tsx`, `src/pages/LoginPage.tsx`, `src/pages/RoleViews.tsx`, and `src/App.tsx`.
- Created unit & integration tests in `src/server/auth/auth.test.ts`.
**Files created:**
- `server.ts`, `supabase/migrations/0001_initial_schema.sql`, `src/shared/types.ts`
- `src/server/config.ts`, `src/server/app.ts`, `src/server/db/sqlite.ts`, `src/server/db/audit.ts`, `src/server/db/seed.ts`
- `src/server/auth/crypto.ts`, `src/server/auth/service.ts`, `src/server/auth/auth.test.ts`
- `src/server/middleware/auth.ts`, `src/server/middleware/rateLimit.ts`, `src/server/routes/auth.ts`
- `src/context/AuthContext.tsx`, `src/components/AppShell.tsx`, `src/pages/LoginPage.tsx`, `src/pages/RoleViews.tsx`
**Files modified:**
- `package.json`, `.gitignore`, `index.html`, `src/index.css`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- Applied `0001_initial_schema` (profiles, auth_sessions, classes, batches, subjects, students, teachers, question_banks, questions, question_options, exams, teacher_exam_assignments, exam_batch_assignments, exam_student_assignments, exam_sessions, qr_tokens, attempt_questions, answers, incidents, exam_results, audit_logs).
**Problems encountered:**
- `tsc --noEmit` flagged `@types/node` `promisify(crypto.scrypt)` 4-argument overload in `src/server/auth/crypto.ts`.
**Investigation and root cause:**
- `@types/node` restricts `promisify(crypto.scrypt)` overloads to 3 parameters (`password, salt, keylen`) rather than accepting the `ScryptOptions` parameter.
**Solution implemented:**
- Replaced `promisify(crypto.scrypt)` with an explicit `Promise` wrapper calling `crypto.scrypt(password, salt, keylen, SCRYPT_OPTIONS, cb)` while preserving explicit `N=16384, r=8, p=1` cost parameters.
**Verification performed:**
- Commands/tests run:
  - `npx --yes tsx --test src/server/auth/auth.test.ts` -> 3/3 tests passed (`scrypt` hashing, session token tamper/expiry rejection, full API bootstrap/login/RBAC/deactivation/logout integration).
  - `npm run lint` (`tsc --noEmit`) -> Passed with 0 errors.
  - `npm run build` (`vite build`) -> Passed cleanly.
  - Headless Chromium (`playwright-cli`): Verified First-Run Admin Setup (`1440x900`), Admin Dashboard metrics after setup, and Student Portal (`390x844` mobile) with 0 console errors.
- Results: All automated tests, type checks, builds, and browser checks passed.
- Manual checks: Cleaned up test `data/examlock.sqlite*` after browser verification so first user opening the preview sees a clean First-Run Institution Setup screen without unknown pre-existing passwords.
**Remaining issues or limitations:**
- Supabase runtime driver wiring (`DB_DRIVER=supabase`) will be finalized once user supplies Supabase project keys at the end.
**Checkpoint / commit:**
- Phase 1 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 2 — Institution management (Student CRUD, CSV import, Teacher CRUD, Batches/Classes/Subjects, Audit Logs).

### Entry 003 — 2026-12-05 — Phase 2 institution management, CSV import, and audit logs
**Phase / milestone:** Phase 2 — Institution management
**Objective:** Implement Admin CRUD for Students, Teachers, Batches, Classes, and Subjects, CSV student import with duplicate/error reporting, password resets with session revocation, audit log viewer, and live Admin Overview metrics.
**Starting state:** Phase 1 complete; user verified admin account creation and dashboard redirect in live app.
**Work completed:**
- Extended `src/shared/types.ts` with `BatchRecord`, `ClassRecord`, `SubjectRecord`, `StudentRecord`, `TeacherRecord`, `AuditLogRecord`, and `CsvImportResult`.
- Implemented `src/server/services/institution.ts` (including pure `parseStudentCsvText` parser, transactional `importStudentsCsv`, duplicate checks, immediate `auth_sessions` revocation on deactivation/password reset, and audit logging).
- Created `src/server/routes/admin.ts` guarded at router level with `requireAuth` + `requireRole('admin')` and Zod schemas, mounted at `/api/admin` in `src/server/app.ts`.
- Enriched `getRoleOverview` in `src/server/auth/service.ts` with batch/subject counts and recent audit entries.
- Created `src/pages/admin/StudentsPage.tsx`, `TeachersPage.tsx`, `AcademicsPage.tsx`, and `AuditLogsPage.tsx`; wired navigation and routes in `AppShell.tsx`, `RoleViews.tsx`, and `App.tsx`.
- Added unit and API integration tests in `src/server/services/institution.test.ts`.
**Files created:**
- `src/server/services/institution.ts`, `src/server/routes/admin.ts`, `src/server/services/institution.test.ts`
- `src/pages/admin/StudentsPage.tsx`, `src/pages/admin/TeachersPage.tsx`, `src/pages/admin/AcademicsPage.tsx`, `src/pages/admin/AuditLogsPage.tsx`
**Files modified:**
- `src/shared/types.ts`, `src/server/app.ts`, `src/server/auth/service.ts`, `src/components/AppShell.tsx`, `src/pages/RoleViews.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (tables created in `0001_initial_schema` already covered all Phase 2 entities).
**Problems encountered:**
- None.
**Investigation and root cause:**
- N/A.
**Solution implemented:**
- N/A.
**Verification performed:**
- Commands/tests run:
  - `npx --yes tsx --test src/server/auth/auth.test.ts src/server/services/institution.test.ts` -> **5/5 passed** (CSV quote/duplicate parsing, institution CRUD, CSV import partial success/errors, session revocation on deactivation, audit trail, and 403 RBAC checks).
  - `npm run lint` (`tsc --noEmit`) -> Passed with 0 errors.
  - `npm run build` (`vite build`) -> Passed cleanly.
  - Headless Chromium (`playwright-cli`) against isolated ephemeral port 3099 (`SQLITE_PATH=:memory:`): Verified Admin Overview, Students, Batches & Subjects, and Audit Logs pages at `1440x900` with clean rendering and zero app errors (preserving user's `data/examlock.sqlite` untouched).
- Results: All automated tests, type checks, builds, and browser checks passed.
- Manual checks: Verified user's existing `data/examlock.sqlite` was not modified during testing.
**Remaining issues or limitations:**
- Supabase live driver wiring deferred until user supplies keys at the end.
**Checkpoint / commit:**
- Phase 2 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 3 — Question bank (Question Banks, 4 question types, publishing lifecycle, and answer-key isolation).

### Entry 004 — 2026-12-05 — Phase 3 question bank management and answer-key isolation
**Phase / milestone:** Phase 3 — Question bank
**Objective:** Implement subject-linked Question Bank CRUD, Question CRUD across all 4 question types (`mcq_single`, `mcq_multi`, `short_text`, `long_text`), publishing lifecycle (`draft`, `published`, `archived`), historical-attempt mutation/delete guards, strict server-side student answer-key stripping, and the Admin Question Banks UI with live Student Preview.
**Starting state:** Phase 2 verified; user instructed "Ok proceed to the next".
**Work completed:**
- Extended `src/shared/types.ts` with `QuestionBankRecord`, `QuestionRecord`, `QuestionOptionRecord`, `StudentQuestionPayload`, and config interfaces.
- Created `src/server/services/questionBank.ts`:
  - Subject-linked Question Bank CRUD with aggregated per-status question counters and reference checks against `exams` / `attempt_questions`.
  - Transactional Question + `question_options` CRUD validating `mcq_single` (exactly 1 correct), `mcq_multi` (>= 1 correct + `exact_match`/`partial_credit`), `short_text` (optional reference answer), `long_text` (optional grading rubric), positive marks, non-negative negative marks, and XSS-safe `validateSafeMediaUrl`.
  - Status lifecycle endpoint (`draft`/`published`/`archived`) and historical-attempt protection (`409` on destructive edits or deletes when referenced in `attempt_questions`).
  - Strict `toStudentQuestionProjection` and `getStudentQuestionPreview` omitting all `isCorrect`, `correctAnswer`, `referenceAnswer`, `gradingRubric`, and `explanation` fields.
  - Audit logging (`ADMIN_QUESTION_BANK_*`, `ADMIN_QUESTION_*`).
- Created `src/server/routes/questionBank.ts` (router-level `requireAuth` + `requireRole('admin')`, Zod validation) and mounted under `/api/admin` in `src/server/app.ts`.
- Built `src/pages/admin/QuestionBanksPage.tsx` and enabled `/admin/question-banks` in `src/components/AppShell.tsx` and `src/App.tsx`.
- Added unit and API integration tests in `src/server/services/questionBank.test.ts`.
**Files created:**
- `src/server/services/questionBank.ts`, `src/server/routes/questionBank.ts`, `src/server/services/questionBank.test.ts`
- `src/pages/admin/QuestionBanksPage.tsx`
**Files modified:**
- `src/shared/types.ts`, `src/server/app.ts`, `src/components/AppShell.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (tables `question_banks`, `questions`, and `question_options` created in `0001_initial_schema` already cover all Phase 3 fields).
**Problems encountered:**
- Initial Playwright screenshot inspection revealed that the 4-column question filter bar truncated the `"Search prompt or topic..."` placeholder at `1440x900`, and trailing separator dots wrapped before topic/count tokens.
**Investigation and root cause:**
- Equal-width 4-column grid (`lg:grid-cols-4`) squeezed the search input inside the 8-column detail panel, and standalone `·` spans allowed line breaks immediately before the label.
**Solution implemented:**
- Widened the search field to `sm:col-span-2 xl:col-span-2` inside `xl:grid-cols-5`, attached `· ` prefixes directly to following metadata spans, and re-verified visually in Chromium.
**Verification performed:**
- Commands/tests run:
  - `npx --yes tsx --test src/server/auth/auth.test.ts src/server/services/institution.test.ts src/server/services/questionBank.test.ts` -> **8/8 passed** (media URL XSS guard, `toStudentQuestionProjection` key stripping, 4 question types, lifecycle transitions, attempt-reference delete/bank guard, RBAC 403, audit trail).
  - `npm run lint` (`tsc --noEmit`) -> Passed with 0 errors.
  - `npm run build` (`vite build`) -> Passed cleanly.
  - Headless Chromium (`playwright-cli`) against isolated `NODE_ENV=production PORT=3599 SQLITE_PATH=:memory:`: Verified Question Banks workspace, Multi-select MCQ editor creation, Student Question Preview modal, and responsive `390x844` mobile layout with `0` console errors and `0` warnings.
- Results: All automated tests, type checks, builds, and browser checks passed.
- Manual checks: Confirmed `data/examlock.sqlite` remained untouched throughout testing.
**Remaining issues or limitations:**
- Supabase live driver wiring deferred until user supplies keys at the end.
**Checkpoint / commit:**
- Phase 3 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 4 — Examination management (Exam builder, schedule window, randomization/navigation/violation policy config, batch/student/teacher assignments, and Student Assigned Exams list).

### Entry 005 — 2026-12-05 — Cross-phase verification audit (Phases 1–3) & search UX polish
**Phase / milestone:** Cross-phase verification (Phases 1–3)
**Objective:** Audit and test every implemented feature across Phases 1, 2, and 3 end-to-end in a real Chromium browser and via server integration tests, fixing any discovered defects.
**Starting state:** Phase 3 complete.
**Work completed:**
- Audited auth, role portals, institution CRUD, CSV import, audit logs, and question bank UI/API code.
- Identified and fixed a search-UX flicker where `loading` replaced populated tables/lists with loading skeletons on every filter keystroke in `StudentsPage.tsx`, `TeachersPage.tsx`, `AuditLogsPage.tsx`, and `QuestionBanksPage.tsx` (now only renders skeletons on initial empty load).
- Ran full end-to-end Playwright Chromium verification across all Phase 1–3 flows (first-run bootstrap, login/logout, forgot password, teacher & student portals, student self-service password change, batches/classes/subjects CRUD + duplicate check, student CRUD + CSV import + password reset + deactivation login block + reactivation, teacher CRUD + reset + deactivate/reactivate, audit log search, question bank CRUD + delete, single-MCQ/short-text/long-text creation, edit, publish, student preview + staff key toggle, archive, filter, delete, and `390x844` mobile drawer navigation).
**Files modified:**
- `src/pages/admin/StudentsPage.tsx`, `src/pages/admin/TeachersPage.tsx`, `src/pages/admin/AuditLogsPage.tsx`, `src/pages/admin/QuestionBanksPage.tsx`, `SPINE.md`
**Verification performed:**
- `npm test` -> **8/8 passed**
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**
- Headless Chromium full E2E audit (`1440x900` + `390x844`) -> **Passed** with 0 uncaught JS errors and 0 server 500 responses.
- Live port 3000 server health & status verified (`{"status":"ok","dbDriver":"sqlite"}`, `initialized: true`).
**Next step:**
- Proceed to Phase 4 — Examination management.

### Entry 006 — 2026-12-05 — Phase 4 examination management, assignments, and role-scoped exam portals
**Phase / milestone:** Phase 4 — Examination management
**Objective:** Implement Admin Examination CRUD, lifecycle transitions, batch/student/teacher invigilator assignments, server-gated Teacher & Student assigned exam APIs and views, automated API integration tests, and end-to-end Playwright visual verification.
**Starting state:** Phase 3 verified; user instructed "Ok proceed to the next phase"; initial Phase 4 service, routes, and `ExamsPage.tsx` authored.
**Work completed:**
- Verified and wired `TeacherDashboardView` (`/api/teacher/exams`) and `StudentDashboardView` (`/api/student/exams`) in `src/pages/RoleViews.tsx` with window availability labels (`Open now`, `Upcoming`, `Window closed`), candidate instructions, fullscreen/navigation policy notes, live session counts, and invigilator permissions (`canSuspend`/`canResume`).
- Aligned `getRoleOverview` teacher `assignedExams` metric in `src/server/auth/service.ts` to count only `scheduled`, `active`, and `completed` examinations matching the Invigilator Workspace list.
- Created `src/server/services/exams.test.ts` covering validation guards, status transition rules, transactional batch/student/teacher assignments, strict draft/unassigned student isolation (`403`/`404`), session-existence structural mutation lock (`409`), RBAC (`403`), and audit logging.
- Verified end-to-end in headless Chromium (`playwright-cli`) across Admin `/admin/exams` (desktop `1440x900` + mobile `390x844`), Teacher Invigilator Workspace, and Student Examination Portal with 0 uncaught JS errors and 0 server 500 responses.
**Files created:**
- `src/server/services/exams.ts`, `src/server/routes/exams.ts`, `src/pages/admin/ExamsPage.tsx`, `src/server/services/exams.test.ts`
**Files modified:**
- `src/shared/types.ts`, `src/server/app.ts`, `src/server/auth/service.ts`, `src/pages/RoleViews.tsx`, `src/components/AppShell.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (`exams`, `teacher_exam_assignments`, `exam_batch_assignments`, and `exam_student_assignments` created in `0001_initial_schema` cover all Phase 4 entities).
**Verification performed:**
- `npm test` -> **9/9 passed** (includes `Phase 4 API integration` covering CRUD, status transitions, assignments, isolation, mutation guard, and RBAC).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4099 SQLITE_PATH=:memory:`) -> Verified Admin Exam Create/Assign/Schedule/Activate/Filter (`1440x900` & `390x844`), Teacher Invigilator Workspace, and Student Examination Portal with 0 JS errors and 0 HTTP 500s.
**Checkpoint / commit:**
- Phase 4 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 5 — QR check-in and teacher scanner.

### Entry 007 — 2026-12-05 — Phase 5 QR check-in, teacher scanner, atomic redemption, and real-time WebSocket updates
**Phase / milestone:** Phase 5 — QR check-in and teacher scanner
**Objective:** Implement cryptographically hashed QR check-in tokens with 120s TTL and refresh invalidation, mobile-first Teacher camera/fallback scanner with explicit Student Verification confirmation, atomic single-use redemption, real-time WebSocket sync + polling fallback, and automated integration + cross-context browser tests.
**Starting state:** Phase 4 verified; user instructed "Ok proceed to next step nad make sure to check and test every feature working well".
**Work completed:**
- Extended `src/shared/types.ts` with `QrTokenPurpose`, `StudentCheckInState`, `TeacherQrValidationResult`, `TeacherQrAuthorizeResult`, `TeacherExamCheckInItem`, and `WsServerEvent`.
- Implemented `/ws` WebSocket hub (`src/server/ws.ts`) authenticating clients via initial `{ type: 'ws:auth', token }` frame (keeping session tokens out of URLs) and wiring `notifyProfile` / `notifyExamTeachers` into `server.ts` and `src/server/app.ts`.
- Built `src/server/services/qrCheckIn.ts` and `src/server/routes/qrCheckIn.ts` (`/api/student/check-in/create`, `/api/student/qr/refresh`, `/api/student/sessions/:sessionId/check-in`, `/api/teacher/qr/validate`, `/api/teacher/qr/authorize`, `/api/teacher/exams/:examId/check-ins`) enforcing SHA-256 hashed tokens, 120s TTL, prior-token invalidation on refresh, `allowManualQrFallback` server guard, teacher/student assignment checks, `PENDING_AUTHORIZATION` state checks, `BEGIN IMMEDIATE` + conditional `WHERE redeemed_at IS NULL` atomic single-use redemption, decline (`CANCELLED`) support, rate limiting, and audit logs (`STUDENT_QR_*`, `TEACHER_QR_*`).
- Built `src/hooks/useExamSocket.ts`, `src/pages/student/QrCheckInView.tsx`, and `src/pages/teacher/QrScannerView.tsx` (`html5-qrcode` rear-camera scanner, torch toggle, explicit Student Verification Panel, live Check-In Queue); wired routes and buttons in `AppShell.tsx`, `RoleViews.tsx`, and `App.tsx`.
- Added `src/server/services/qrCheckIn.test.ts` testing hashed DB storage, refresh invalidation, expired token rejection (`410`), manual fallback blocking (`403`), wrong-exam (`409`) & unassigned-teacher (`403`) rejection, non-auto-authorizing validation, real-time WebSocket `session:updated` push, simultaneous double-redemption race (`200` + `409`), and decline (`CANCELLED`) flow.
**Files created:**
- `src/server/ws.ts`, `src/server/services/qrCheckIn.ts`, `src/server/routes/qrCheckIn.ts`, `src/server/services/qrCheckIn.test.ts`
- `src/hooks/useExamSocket.ts`, `src/pages/student/QrCheckInView.tsx`, `src/pages/teacher/QrScannerView.tsx`
**Files modified:**
- `src/shared/types.ts`, `src/server/app.ts`, `server.ts`, `src/components/AppShell.tsx`, `src/pages/RoleViews.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (`exam_sessions` and `qr_tokens` created in `0001_initial_schema` already cover all Phase 5 fields).
**Problems encountered:**
- First `playwright-cli` run hit stale orphaned server processes on ports `4099`/`4199` left by `npx` child spawning, and strict-mode ambiguity on `getByLabel('Password')` matching `"Show password"`.
**Investigation and root cause:**
- Invoking `npx tsx` in background kept the grandchild `node` server running after subshell termination; exact label matching resolves `Textbox "Password"` cleanly without colliding with the visibility toggle button.
**Solution implemented:**
- Cleaned orphaned background test servers, ran isolated `NODE_ENV=production PORT=4299 SQLITE_PATH=:memory:` via `./node_modules/.bin/tsx` with child-PID cleanup trap, and verified two simultaneous browser contexts (`Student` + `Teacher`) end-to-end.
**Verification performed:**
- `npm test` -> **10/10 passed** (including full Phase 5 QR & WebSocket race test).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4299 SQLITE_PATH=:memory:`): Verified Student QR generation + refresh token invalidation + Teacher verification panel + explicit Authorize + automatic WebSocket transition to `Authorization Confirmed` across `1440x900` and `390x844` with 0 JS errors and 0 HTTP 500s.
**Checkpoint / commit:**
- Phase 5 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 6 — Examination engine.

### Entry 008 — 2026-12-06 — Question Bank Bulk Import (CSV & JSON)
**Phase / milestone:** Phase 3 enhancement (User-requested Question Bank Bulk Import)
**Objective:** Allow administrators to import multiple questions along with their options and correct answers at once via CSV or JSON inside the Question Banks workspace.
**Starting state:** Phase 5 complete; user requested bulk question import and a testable sample.
**Work completed:**
- Added `BulkQuestionImportResult` to `src/shared/types.ts`.
- Implemented RFC-4180 multiline CSV parser `parseQuestionsCsvText`, JSON parser `parseQuestionsJsonText`, and transactional `bulkImportQuestions` in `src/server/services/questionBank.ts` supporting `mcq_single`, `mcq_multi`, `short_text`, `long_text`, up to 10 options (`option_1`..`option_10`), numeric (`1,3`) or letter (`A,C`) correct keys, partial-success row error reporting, and `ADMIN_QUESTION_BULK_IMPORT` audit logging.
- Exposed `POST /api/admin/question-banks/:bankId/questions/bulk-import` in `src/server/routes/questionBank.ts` with Zod validation.
- Added the **Bulk import** modal in `src/pages/admin/QuestionBanksPage.tsx` with CSV/JSON format toggle, file upload, paste editor, default status selector, **Load sample**, and **Sample CSV** download.
- Added unit and integration tests in `src/server/services/questionBank.test.ts` and verified in headless Chromium (`playwright-cli`).
**Files modified:**
- `src/shared/types.ts`, `src/server/services/questionBank.ts`, `src/server/routes/questionBank.ts`, `src/pages/admin/QuestionBanksPage.tsx`, `src/server/services/questionBank.test.ts`, `SPINE.md`
**Verification performed:**
- `npm test` -> **11/11 passed**.
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4299 SQLITE_PATH=:memory:`): Verified opening **Bulk import**, clicking **Load sample**, running **Import questions** (`Imported 4 of 4 questions (0 skipped)`), and confirming all 4 questions appeared in the Question Bank with 0 JS errors and 0 HTTP 500s.
**Next step:**
- Proceed to Phase 6 — Examination engine (when user is ready).

### Entry 009 — 2026-12-06 — Phase 6 examination engine, autosave, and objective grading
**Phase / milestone:** Phase 6 — Examination engine
**Objective:** Implement server-controlled examination launch, persisted random/seeded question & option ordering, distraction-free one-question-at-a-time exam interface, versioned debounced autosave with offline draft queue, idempotent submission, deadline auto-submission sweeps, immediate objective MCQ scoring, and unit/API/E2E verification.
**Starting state:** Phase 5 & Bulk Question Import verified; user instructed "Ok move to phase 6 and also check and test everything that you will build".
**Work completed:**
- Extended `src/shared/types.ts` with `AnswerPayload`, `SavedAnswerState`, `StudentExamAttemptState`, `SaveAnswerResult`, and `SubmitExamResult`.
- Implemented pure scoring and attempt-selection helpers in `src/server/services/examScoring.ts` (`cryptoShuffle`, `computeAuthoritativeEndsAt`, `selectAndOrderQuestionsForAttempt`, `isAnswerNonEmpty`, and `scoreObjectiveAttempt` supporting `mcq_single`, `mcq_multi` `exact_match`/`partial_credit`, negative marking clamped `>= 0`, and `pending_review` when descriptive responses exist).
- Implemented transactional exam engine services in `src/server/services/examEngine.ts` (`startStudentExam`, `getStudentExamSession`, `saveStudentAnswer`, `submitStudentExam`, and `sweepExpiredExamSessions`), mounted under `/api` via `src/server/routes/examEngine.ts` (`requireAuth` + `requireRole('student')`, Zod validation, rate limiters).
- Added 15-second background deadline expiration sweep (`.unref()`) in `server.ts` and pre-read expiration sweeps across teacher/student exam queries in `src/server/routes/exams.ts`.
- Built distraction-free `src/pages/student/ExamSessionView.tsx` outside `AppShell` with server-offset countdown timer, Question Navigator respecting `allowPreviousNavigation`, `localStorage` offline draft queue (`examlock_draft_${sessionId}`) with automatic `online` flush reconciliation, desktop & mobile sync status indicator, WebSocket `session:updated` listener, Submit Confirmation modal, and Submission Confirmation view; wired `Start Examination`, `Resume Examination`, and `Open Examination` actions in `QrCheckInView.tsx`, `RoleViews.tsx`, and `App.tsx`.
- Added unit and API integration test suite `src/server/services/examEngine.test.ts` covering scoring math, deadline clamping, start gating, refresh stability, zero key leakage, cross-student isolation, versioned autosave/conflict handling, deadline auto-submit + late write rejection (`409`), and idempotent double-submit + `exam_results` accuracy.
**Files created:**
- `src/server/services/examScoring.ts`, `src/server/services/examEngine.ts`, `src/server/routes/examEngine.ts`, `src/server/services/examEngine.test.ts`, `src/pages/student/ExamSessionView.tsx`
**Files modified:**
- `src/shared/types.ts`, `src/server/app.ts`, `server.ts`, `src/server/routes/exams.ts`, `src/pages/student/QrCheckInView.tsx`, `src/pages/RoleViews.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (`exam_sessions`, `attempt_questions`, `answers`, `exam_results`, and `audit_logs` created in `0001_initial_schema` already cover all Phase 6 fields).
**Problems encountered:**
- Initial `saveStudentAnswer` implementation threw `ExamEngineError(409, ..., 'DEADLINE_PASSED')` inside `withTransaction`, causing SQLite transaction rollback to revert the `AUTO_SUBMITTED` transition and `exam_results` insert.
- Visual review of mobile screenshot (`390x844`) identified that the header save status indicator (`hidden md:flex`) left mobile examinees without visible autosave status feedback.
**Investigation and root cause:**
- Throwing inside `withTransaction` triggers automatic `ROLLBACK`; expired writes need the auto-submit state transition committed first before returning `409`.
- Hiding save status below `md` without a secondary subline slot omitted sync reassurance on mobile viewports.
**Solution implemented:**
- Refactored `saveStudentAnswer` to commit the `AUTO_SUBMITTED` + `exam_results` + `audit_logs` transaction and return `{ kind: 'expired', ctx }`, then emit WebSocket notification and throw `409 DEADLINE_PASSED` after commit.
- Extracted `syncStatusNode` in `ExamSessionView.tsx` and rendered it in the progress subline (`md:hidden`) for mobile viewports, verified cleanly at `390x844`.
**Verification performed:**
- `npm test` -> **15/15 passed** (includes 4 Phase 6 unit & API integration tests).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4299 SQLITE_PATH=:memory:`): Verified two-browser Student QR check-in -> Teacher Verify & Authorize -> Start Examination -> MCQ single/multi/short-text answering + autosave -> browser reload & Question Navigator navigation -> desktop (`1440x900`) & mobile (`390x844`) layout & save indicator -> Submit Exam modal -> Submitted confirmation -> portal status `SUBMITTED`, with 0 console errors and 0 server 500s.
**Checkpoint / commit:**
- Phase 6 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 7 — Browser monitoring and incidents.

### Entry 010 — 2026-12-06 — Phase 7 browser monitoring, heartbeat tracking, auto-suspension, and teacher session monitor
**Phase / milestone:** Phase 7 — Browser monitoring and incidents
**Objective:** Implement transparent, honest browser monitoring during active examinations, server-side heartbeat and incident ingestion with cooldown/deduplication and configurable warning/auto-suspension thresholds, stale heartbeat detection, WebSocket push updates, and the Teacher Live Session Monitor & Incident Console.
**Starting state:** Phase 6 verified; user requested "Proceed to Phase 7 and must check those things that you will build".
**Work completed:**
- Extended `src/shared/types.ts` with `IncidentSeverity`, `IncidentReviewStatus`, `HeartbeatAckResult`, `RecordIncidentResult`, `TeacherMonitorSessionItem`, `TeacherIncidentRecord`, `TeacherExamMonitorSnapshot`, and `WsServerEvent` variants (`incident:recorded`, `monitor:heartbeat`), plus `warningThreshold`, `suspendThreshold`, `activePenaltyCount`, and `suspensionReason` on `StudentExamAttemptState`.
- Created `src/server/services/monitoringPolicy.ts` isolating pure monitoring rules (10s same-type cooldown, 4s `WINDOW_BLUR`-after-`PAGE_HIDDEN` suppression, non-penalty handling for `CONNECTION_INTERRUPTION`/`HEARTBEAT_MISSED`, configurable threshold evaluation, and >45s heartbeat staleness checks).
- Created `src/server/services/monitoring.ts` and `src/server/routes/monitoring.ts` implementing `POST /api/sessions/:sessionId/heartbeat`, `POST /api/sessions/:sessionId/incidents` (Zod-locked against `MANUAL_TEACHER_FLAG`/`HEARTBEAT_MISSED` client spoofing), `detectAndRecordStaleHeartbeats`, `getTeacherExamMonitorSnapshot`, and `acknowledgeTeacherIncident`; mounted routers in `src/server/app.ts`, wired stale-heartbeat checks into `server.ts`, and exported expiry/notification helpers in `src/server/services/examEngine.ts`.
- Updated `src/pages/student/ExamSessionView.tsx` with non-blocking user-initiated fullscreen prompt & fallback copy, `visibilitychange`/`fullscreenchange`/2.5s debounced `blur`/`online`/`offline` listeners, 20s heartbeat loop, visible warning banner, transparent **Session Monitoring Disclosure** card, and Suspension Reason display.
- Built `src/pages/teacher/MonitoringView.tsx` mounted at `/teacher/incidents` in `src/App.tsx` and enabled in `src/components/AppShell.tsx` and `src/pages/RoleViews.tsx`, delivering live WebSocket monitoring, 6-metric KPI strip, candidate state/search filters, heartbeat staleness telemetry, and incident acknowledgement.
- Added unit and API/WS integration tests in `src/server/services/monitoring.test.ts`.
**Files created:**
- `src/server/services/monitoringPolicy.ts`, `src/server/services/monitoring.ts`, `src/server/routes/monitoring.ts`, `src/server/services/monitoring.test.ts`, `src/pages/teacher/MonitoringView.tsx`
**Files modified:**
- `src/shared/types.ts`, `src/server/services/examEngine.ts`, `src/server/app.ts`, `server.ts`, `src/pages/student/ExamSessionView.tsx`, `src/components/AppShell.tsx`, `src/pages/RoleViews.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (`incidents` and `exam_sessions` columns created in `0001_initial_schema` already cover all Phase 7 fields).
**Problems encountered:**
- Visual critique of the initial Teacher Monitor desktop (`1440x900`) screenshot showed the two top-right header action buttons (`Scan QR Check-In`, `Refresh Feed`) wrapping onto two stacked lines when paired with a long subtitle paragraph.
**Investigation and root cause:**
- The button wrapper lacked `shrink-0` / `sm:flex-nowrap` while the sibling header text lacked `min-w-0`.
**Solution implemented:**
- Added `min-w-0` to the header title wrapper and `sm:flex-nowrap shrink-0` to the header button container in `src/pages/teacher/MonitoringView.tsx`, then rebuilt and re-verified cleanly in Chromium.
**Verification performed:**
- `npm test` -> **17/17 passed** (includes `monitoringPolicy` unit assertions + end-to-end API/WS tests for cross-student `403`, spoofing `400`, cooldown/blur suppression, non-penalty network interruptions, warning -> auto-suspend locking answers/`ends_at`, stale heartbeat detection, unassigned teacher `403`, and incident acknowledgement + audit logs).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4399 SQLITE_PATH=:memory:`): Verified live Student + Teacher dual contexts (`Enter Fullscreen` prompt, transparent disclosure, Q1 autosave, `visibilitychange` warning `1/2`, real fullscreen enter + exit triggering `2/2` auto-suspend, live WebSocket Teacher Monitor update to `Suspended`, incident acknowledgement, and responsive `1440x900` & `390x844` views with 0 console errors).
**Checkpoint / commit:**
- Phase 7 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 8 — Suspension, teacher reauthorization, and resumption.

### Entry 011 — 2026-12-06 — Phase 8 suspension, teacher reauthorization, and resumption
**Phase / milestone:** Phase 8 — Suspension, teacher reauthorization, and resumption
**Objective:** Implement strict session suspension enforcement, student re-entry QR generation, teacher manual suspend & resume approval/rejection with mandatory invigilation notes, and preservation of saved answers and original `ends_at` deadlines.
**Work completed:**
- Enforced server-side `SUSPENDED` / `RESUME_PENDING` transitions preserving saved answers and `ends_at`, with teacher suspend and resume endpoints, audit logging, WebSocket updates, and Student Suspended Screen + Teacher Monitor suspend/resume controls.
**Verification performed:**
- `npm test` -> **17/17 passed**, `tsc --noEmit` & `vite build` passed, and headless Chromium E2E passed across desktop (`1440x900`) and mobile (`390x844`).
**Next step:**
- Proceed to Phase 9 — Results, grading, and reporting.

### Entry 012 — 2026-12-07 — Phase 9 results, descriptive grading queue, release controls, and CSV reporting
**Phase / milestone:** Phase 9 — Results, grading, and reporting
**Objective:** Build Teacher/Admin Descriptive Grading Queues, automatic `exam_results` total & pass/fail recomputation, exam release/withhold and post-exam explanation visibility controls, strictly release-gated Student Results portal, and formula-sanitized CSV exports.
**Starting state:** Phase 8 verified; user requested proceeding to the next phase with full testing and feature verification.
**Work completed:**
- Created `supabase/migrations/0002_grading_release_and_explanations.sql` and updated `src/server/db/sqlite.ts` (idempotent `exams.show_explanations` column upgrade + `descriptive_grades` table & index).
- Extended `src/shared/types.ts`, `src/server/services/exams.ts`, and `src/server/routes/exams.ts` with `showExplanations` policy configuration and effective release calculation (`results_released` or `result_release_at <= now`).
- Created `src/server/services/results.ts` and `src/server/routes/results.ts` mounted in `src/server/app.ts` covering:
  - Role-scoped `GET/POST /api/teacher/grading-queue` & `/api/teacher/grading/:sessionId/questions/:questionId` (403 for unassigned teachers) and `/api/admin/grading-queue` / `/api/admin/grading/...` with range validation (`0..maxMarks`), `descriptive_grades` upsert, automatic `exam_results` total + pass/fail recomputation, and `TEACHER_GRADE_DESCRIPTIVE` / `ADMIN_GRADE_DESCRIPTIVE` audit logs.
  - `GET /api/admin/results`, `POST /api/admin/exams/:examId/results-release` (`released`, `showExplanations`, `resultReleaseAt` with `ADMIN_RESULTS_RELEASE` / `ADMIN_RESULTS_WITHHOLD` audit logs), and authenticated CSV downloads (`results.csv`, `incidents.csv`, `audit-logs.csv`) with RFC-4180 + spreadsheet formula-injection sanitization (`=`, `+`, `-`, `@`, `\t`, `\r`) and export audit logging.
  - Strictly release-gated & ownership-scoped `GET /api/student/results` (masking scores as `null` / `'unreleased'` before release) and `GET /api/student/results/:sessionId` (`403` before release or cross-student; strips `explanation` & `correctAnswerSummary` unless `showExplanations` is true).
- Built UI consoles: `src/components/DescriptiveGradingPanel.tsx`, `src/pages/teacher/GradingQueueView.tsx`, `src/pages/admin/ResultsReportsPage.tsx`, `src/pages/student/StudentResultsView.tsx`; updated `src/pages/admin/ExamsPage.tsx`, `src/components/AppShell.tsx`, `src/pages/RoleViews.tsx`, and `src/App.tsx`.
- Added unit and API integration tests in `src/server/services/results.test.ts`.
**Files created:**
- `supabase/migrations/0002_grading_release_and_explanations.sql`, `src/server/services/results.ts`, `src/server/routes/results.ts`, `src/server/services/results.test.ts`
- `src/components/DescriptiveGradingPanel.tsx`, `src/pages/teacher/GradingQueueView.tsx`, `src/pages/admin/ResultsReportsPage.tsx`, `src/pages/student/StudentResultsView.tsx`
**Files modified:**
- `src/server/db/sqlite.ts`, `src/shared/types.ts`, `src/server/services/exams.ts`, `src/server/routes/exams.ts`, `src/server/app.ts`
- `src/pages/admin/ExamsPage.tsx`, `src/components/AppShell.tsx`, `src/pages/RoleViews.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- Applied migration `0002_grading_release_and_explanations` (`exams.show_explanations`, `descriptive_grades`).
**Problems encountered:**
- Initial pending-tab save in `DescriptiveGradingPanel` removed the graded item from the pending filter before the user could read the inline confirmation message inside the item card.
- Visual review & test validation confirmed `questionBank` stores `referenceAnswer` on `short_text` and `gradingRubric` on `long_text`.
**Investigation and root cause:**
- Refreshing the `pending` queue removes the just-graded item immediately, so confirmation feedback needs to live above the queue list as well as on the item card.
**Solution implemented:**
- Added a top-level `lastSavedBanner` confirmation alert in `DescriptiveGradingPanel.tsx` displaying student name, marks saved, recomputed session total, and pass/fail status across queue refreshes.
**Verification performed:**
- `npm test` -> **19/19 passed** (includes CSV formula sanitization unit tests + full Phase 9 integration covering unreleased masking, unassigned teacher `403`, out-of-range mark `400`, fail->pass recomputation, cross-student `403`, explanation visibility toggle, manual withhold, and CSV downloads/audit logs).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Headless Chromium (`playwright-cli` on isolated `PORT=4596`/`4594 SQLITE_PATH=:memory:`): Verified Student Results Before Release (`Withheld`, zero score leakage), Teacher Descriptive Grading Queue (`Model answer` display, save grade confirmation banner, `Graded (1)` count), Admin Exams `showExplanations` edit modal toggle, Admin Results & Reports (KPI strip, `Release Results`, authenticated `examlock-results.csv` download), and Student Released Breakdown + Explanations across desktop (`1440x900`) and mobile (`390x844`) with 0 console errors and zero horizontal overflow.
**Checkpoint / commit:**
- Phase 9 verified baseline (no Git commit; Git not initialized).
**Next step:**
- Proceed to Phase 10 — Security hardening, testing, documentation, and deployment.

### Entry 013 — 2026-12-07 — Enforced exam lockdown (fullscreen, keyboard lock, tab-switch blocking)

**Phase / milestone:** Phase 10 — Security hardening (exam integrity)
**Objective:** Close the reported integrity gap where a candidate could exit fullscreen, open other tabs/windows, and search for answers while an examination was `IN_PROGRESS`, without the examination UI preventing it.
**Starting state:** Phase 9 verified and deployed to Vercel. Fullscreen was an optional, dismissible prompt; leaving it only recorded an incident while the candidate could keep reading and answering.
**Work completed:**
- Added `src/lib/examLockdown.ts` with browser-lockdown primitives: fullscreen support detection, `enterExamFullscreen()`/`exitExamFullscreen()`, Keyboard Lock API integration (`navigator.keyboard.lock()` captures `Esc`, `Ctrl+T`, `Ctrl+W`, `Alt+Tab` on Chromium while JS fullscreen is active), a pure `isBlockedExamShortcut()` classifier, and `installExamContentGuards()` (blocks context menu, copy, cut, paste, drag, and browser shortcut keydowns).
- Rewrote `src/pages/student/ExamSessionView.tsx` monitoring UX: the dismissible "Enter Fullscreen" prompt is gone. A non-dismissible full-screen lockdown overlay now covers and blocks the entire examination whenever fullscreen is lost or the document becomes hidden, with an explicit "Return to Fullscreen" action, alert counter, and an honest statement that browser security prevents physical device locking.
- Fullscreen is now requested synchronously from the start/resume user gesture in `QrCheckInView.tsx` and `RoleViews.tsx`; if a reload lands outside fullscreen, the blocking overlay requires an explicit "Return to Fullscreen" click (a valid user gesture) before the examination is readable again.
- Added `beforeunload` navigation guard, keyboard lock acquisition on every fullscreen entry, automatic unlock/exit when the attempt ends, and a 4s monitoring-suppression window so browser fullscreen/permission prompts do not create false incidents.
- Updated the in-exam Session Monitoring Disclosure to state that fullscreen is enforced, copy/paste and shortcuts are disabled, and no keystrokes are transmitted.
- Added `src/lib/examLockdown.test.ts` and extended the test script to `src/server/**/*.test.ts src/lib/**/*.test.ts`.
**Files created:**
- `src/lib/examLockdown.ts`, `src/lib/examLockdown.test.ts`
**Files modified:**
- `src/pages/student/ExamSessionView.tsx`, `src/pages/student/QrCheckInView.tsx`, `src/pages/RoleViews.tsx`, `package.json`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- None (reuses `FULLSCREEN_EXIT`, `PAGE_HIDDEN`, `WINDOW_BLUR` incident types and the existing warning/suspend policy).
**Problems encountered:**
- Web browsers intentionally do not allow a page to trap the user: `Esc`, `Alt+Tab`, `Ctrl+W`, window close, and OS-level app switching cannot be permanently blocked by JavaScript. Any "kiosk" claim beyond detection + blocking + suspension would be dishonest.
**Investigation and root cause:**
- The original Phase 7 implementation treated fullscreen as an optional prompt (`fullscreenPromptDismissed`) and only logged an incident after an exit, leaving the questions readable and answerable outside fullscreen. The violation policy existed server-side but the UI never made compliance mandatory.
**Solution implemented:**
- Mandatory lockdown overlay (exam content is unreadable and non-interactive outside fullscreen), automatic fullscreen acquisition, Chromium Keyboard Lock capture, content-copy guards, `beforeunload` guard, and server-recorded exits that trigger the configured warn/suspend thresholds.
**Verification performed:**
- `npm test` -> **21/21 passed** (adds 2 lockdown shortcut-classifier tests; all Phase 1–9 suites unchanged).
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- Manual reasoning verified against MDN/Chrome Keyboard Lock documentation: `lock()` requires JS-initiated fullscreen and transient user activation, Chromium keeps a 2-second `Esc` escape hatch, and iOS Safari does not support document fullscreen (handled by a non-blocking fallback banner instead of a hard lockout).
**Checkpoint / commit:**
- Committed and pushed to `main` (Vercel auto-deploys).
**Next step:**
- Candidate re-test on a Chromium browser with an exam whose violation policy has `requireFullscreen = true`; confirm fullscreen auto-entry, blocked `Esc`/`Ctrl+T`, lockdown overlay on tab switch, and suspension at the configured threshold.

### Entry 014 — 2026-12-08 — Lockdown v2: terminating the attempt on fullscreen/visibility breach

**Phase / milestone:** Phase 10 — Security hardening (exam integrity)
**Objective:** Replace the warn/suspend-only lockdown with a true single-chance lockdown: leaving fullscreen or hiding the examination tab closes the attempt immediately, and the candidate can only try again after the invigilator scans a fresh QR code.
**Starting state:** Lockdown v1 (Entry 013) blocked the screen outside fullscreen and recorded incidents, but the server still auto-suspended at the configured strike threshold, so a determined candidate could exit, absorb a suspension, and resume after teacher reauthorization. Requirements now forbid any second chance during a live attempt.
**Work completed:**
- Added `TERMINATED` to `ExamSessionStatus` plus `terminated_at` / `termination_reason`, with SQLite idempotent columns **and a table rebuild** (SQLite cannot alter a `CHECK` constraint in place) and a PostgreSQL migration `supabase/migrations/0004_session_termination_lockdown.sql`.
- `monitoringPolicy.ts`: added `TERMINATION_INCIDENT_TYPES = { FULLSCREEN_EXIT, PAGE_HIDDEN }`, `isTerminationIncidentType()`, and removed automatic suspension from `evaluateViolationThreshold()` (it now only logs/warns).
- `monitoring.ts`: `recordStudentIncident()` atomically flips `IN_PROGRESS → TERMINATED`, stores the reason, writes `STUDENT_SESSION_AUTO_TERMINATE`, and emits `incident:recorded` + `checkin:updated`; monitor snapshot/summary expose `terminatedAt`, `terminationReason`, and `terminated`.
- `examEngine.ts`: attempt payload carries `terminationReason`; `start` rejects terminated sessions with `SESSION_TERMINATED`, `save` returns `SESSION_CLOSED`, and `submit` returns `SESSION_TERMINATED`.
- `qrCheckIn.ts`: `createOrGetStudentCheckIn()` no longer treats `TERMINATED` as an active or completed attempt, so a fresh check-in creates a new `PENDING_AUTHORIZATION` session; the normal authorization + start flow then applies.
- `ExamSessionView.tsx`: breach handling is terminal. `FULLSCREEN_EXIT` / `PAGE_HIDDEN` set a permanent breach overlay, mark `examlock:breach:<sessionId>` in `sessionStorage`, retry the close POST every 3s if offline, and redirect to the QR check-in screen; the initial gate is a non-dismissible “Enter Fullscreen” screen; `WINDOW_BLUR` is still logged only.
- `App.tsx` / `QrCheckInView.tsx`: added `onReturnToCheckIn` navigation to `/student/check-in/:examId?closed=fullscreen` and a red “Your examination was closed” notice on that screen.
- `MonitoringView.tsx`: `Terminated (lockdown)` status, terminated count in the combined `Closed` KPI/filter, and shield icon for terminated rows.
**Files created:**
- `supabase/migrations/0004_session_termination_lockdown.sql`
**Files modified:**
- `src/shared/types.ts`, `src/server/db/sqlite.ts`, `src/server/services/monitoringPolicy.ts`, `src/server/services/monitoring.ts`, `src/server/services/examEngine.ts`, `src/server/services/monitoring.test.ts`, `src/server/services/results.test.ts`, `src/pages/student/ExamSessionView.tsx`, `src/pages/student/QrCheckInView.tsx`, `src/pages/teacher/MonitoringView.tsx`, `src/App.tsx`, `IMPLEMENTATION_PLAN.md`, `SPINE.md`
**Database migrations or schema changes:**
- Added `exam_sessions.terminated_at timestamptz`, `exam_sessions.termination_reason text`, and broadened `exam_sessions_status_check` to include `TERMINATED`; applied to Supabase project `ubafrfmxleeeqblcvbur` and verified the columns/constraint.
**Problems encountered:**
- `WINDOW_BLUR` fires on benign OS/browser events (e.g. permission prompts, notification focus), so it cannot safely terminate an attempt; only fullscreen exit and document hiding are terminal.
- Reloading or losing the network after a breach must not restore the attempt: the client keeps a local terminal breach state and retries until the server confirms, while the server is already authoritative for any later request.
- SQLite file-backed databases kept the old status `CHECK`; added a safe table rebuild that preserves rows and recreates the `exam_sessions` indexes.
**Investigation and root cause:**
- v1 treated lockdown violations as strike-based and reused the Phase 7/8 suspension state machine. That let a candidate intentionally trip the threshold and resume after teacher review, which violates the new “no second chance while an attempt is live” requirement.
**Solution implemented:**
- Terminal `TERMINATED` state driven directly by the two unambiguous lockdown events, with a fresh QR scan as the only retry path and explicit server guards on start/save/submit.
**Verification performed:**
- `npm test` -> **21/21 passed**. The monitoring integration now verifies: `WINDOW_BLUR` warns without suspending, duplicate blur is deduplicated, `PAGE_HIDDEN` returns `action: 'terminated'` / `status: 'TERMINATED'` / a termination reason, edits return `409 SESSION_CLOSED`, saved answers and `endsAt` are preserved, the teacher snapshot reports `terminated: 1` with `terminationReason`, `STUDENT_SESSION_AUTO_TERMINATE` is audited, and a terminated student can create a new check-in, is blocked before authorization, then starts a fresh attempt after a new teacher QR authorization. The Phase 9 suite was updated to use `WINDOW_BLUR` for its non-terminal incident fixture.
- `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **Passed (0 errors)**.
- SQLite rebuild migration exercised against an old-schema database (row preserved, `TERMINATED` accepted) and against the local `data/examlock.sqlite`.
- Supabase migration applied transactionally and verified (`terminated_at`, `termination_reason`, constraint includes `TERMINATED`).
**Checkpoint / commit:**
- Committed and pushed to `main` (Vercel auto-deploys).
**Next step:**
- Re-test on Chromium: begin an authorized exam, confirm automatic fullscreen/keyboard lock, exit fullscreen or switch tabs, confirm the attempt shows `Terminated (lockdown)` in the teacher monitor and the student lands on the QR check-in notice; rescan the QR and confirm a brand-new attempt starts with zero penalties.

## 5. Failed attempts and lessons learned
- None recorded yet.

## 6. Decisions and rationale
- **D-001 (2026-12-05) — Retain Vite 8 + React 19 + Express 4 (`server.ts`) instead of migrating to Next.js App Router:**
  - *Rationale:* The workspace and AI Studio preview/build pipeline (`vite.config.ts`, port 3000, `compile_applet`) are natively configured for Vite + Express. Express `server.ts` with mounted `vite.middlewares` in dev and static serving in production gives identical trusted server-side route boundaries, Zod validation, WebSocket realtime, and zero-cost open-source deployment without breaking container tooling.
- **D-002 (2026-12-05) — Author authoritative PostgreSQL/Supabase schema & RLS migrations alongside a zero-config local transactional database adapter (`node:sqlite`):**
  - *Rationale:* No Supabase credentials exist in the runtime environment. Providing a strict server-side repository layer backed by ACID `node:sqlite` locally (and shipping complete Supabase PostgreSQL + RLS migrations in `supabase/migrations/`) ensures every feature, transaction, and Playwright test works out-of-the-box at zero cost while preserving a clean path to Supabase PostgreSQL.

## 7. Recovery and rollback guide
- Last known-good checkpoint: Phase 0 baseline (Entry 001).
- How to inspect the current Git diff: Git is not initialized yet. Once initialized (with owner permission), use `git status` and `git diff`.
- How to restore a specific file safely: Without Git, back up modified files before overwriting; once Git is initialized, use `git restore --source=<commit> -- <file>`.
- How to revert a specific commit safely: Once Git is initialized, prefer `git revert <commit>` over `git reset --hard`.
- Database migration rollback or forward-fix notes: Forward-fix migrations preferred; never drop populated tables without an explicit backup export.
- Environment/configuration notes: Secrets live only in runtime environment variables (never commit `.env` or write keys into source files).
- Recovery warnings: Never run `rm -rf data/` or `git reset --hard` without confirming whether local SQLite exam data or uncommitted work exists.

## 8. Open issues and technical debt
| ID | Description | Severity | Affected files/features | Current status | Proposed next action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ISSUE-001 | Git repository not initialized | Low | Repository root | Open | Ask project owner before running `git init` |
| ISSUE-002 | Supabase credentials not configured in environment | Medium | Database / Auth layer | Open | Confirm runtime DB strategy (`node:sqlite` + Supabase SQL migrations vs. external Supabase keys vs. Cloud SQL) |

## 9. Phase completion record
- Phase 0 — Repository inspection and planning: **Complete** (Verified in Entry 001)
- Phase 1 — Foundation and authentication: **Complete** (Verified in Entry 002)
- Phase 2 — Institution management: **Complete** (Verified in Entry 003)
- Phase 3 — Question bank: **Complete** (Verified in Entry 004)
- Phase 4 — Examination management: **Complete** (Verified in Entry 006)
- Phase 5 — QR authorization: **Complete** (Verified in Entry 007)
- Phase 6 — Examination engine: **Complete** (Verified in Entry 009)
- Phase 7 — Browser monitoring: **Complete** (Verified in Entry 010)
- Phase 8 — Suspension and reauthorization: **Complete** (Verified in Entry 011)
- Phase 9 — Results and grading: **Complete** (Verified in Entry 012)
- Phase 10 — Security, testing, and deployment: **In progress** (lockdown v2 implemented in Entry 014)
