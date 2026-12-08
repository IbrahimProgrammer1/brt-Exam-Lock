# ExamLock — Implementation Plan

This plan follows the exact priority order defined in Section 19 of the ExamLock specification. No phase may be marked complete until its functionality is implemented, tested, and verified.

---

## Phase 0 — Repository inspection and planning
- [x] Inspect repository structure, dependencies, and runtime environment (`Node v22.23.5`, Vite 8, React 19, Express 4, Tailwind CSS 4).
- [x] Verify `.git` status (not initialized; flagged for owner confirmation).
- [x] Read complete specification (`ExamLock_Product_Requirements_and_Technical_Specification__2__6ac0370a.md`).
- [x] Update `metadata.json` and `index.html` title/meta.
- [x] Create `.env.example` documenting all environment variables without secrets.
- [x] Create `SPINE.md`, `IMPLEMENTATION_PLAN.md`, and `ARCHITECTURE.md`.

**Acceptance:** Project structure, architecture, risks, and phased roadmap are documented; existing files are preserved.

---

## Phase 1 — Foundation and authentication
- [x] Create Express full-stack entry point (`server.ts`) mounting `vite.middlewares` in dev and static `dist` in production on port 3000.
- [x] Configure Zod environment validation and structured server config.
- [x] Install core open-source dependencies (`zod`, `qrcode`, `@types/qrcode`, `html5-qrcode`, `ws`, `@types/ws`, `@supabase/supabase-js`).
- [x] Design & apply initial database schema + migrations (`supabase/migrations/0001_initial_schema.sql` with PostgreSQL + RLS policies, plus local `node:sqlite` schema bootstrap).
- [x] Implement server-side authentication (`scrypt` password hashing, HMAC-signed Bearer in-memory session tokens backed by `auth_sessions`, inactive-account blocking, password reset request logging, and password change).
- [x] Implement first-run admin bootstrap (via `ADMIN_BOOTSTRAP_PASSCODE` or one-time UI claim when no admin exists) plus deterministic dev/test seed command (`npm run seed`) for Admin, Teacher, and Student test accounts.
- [x] Implement server-side RBAC middleware (`requireAuth`, `requireRole('admin' | 'teacher' | 'student')`).
- [x] Build protected React navigation shells for Admin, Teacher, and Student roles with calm academic light-theme design system.
- [x] Write and run unit & integration tests for auth, password hashing, and RBAC rejection (`401`/`403`).

**Acceptance:** Separate admin, teacher, and student accounts can sign in, access only their permitted routes and APIs, and inactive accounts are rejected.

---

## Phase 2 — Institution management
- [x] Implement Admin CRUD APIs & UI for Students (create, edit, deactivate, search, batch assignment, reset access).
- [x] Implement Student CSV import with row-level validation, duplicate student ID / email detection, and error reporting.
- [x] Implement Admin CRUD APIs & UI for Teachers (create, activate/deactivate, employee number, exam/batch assignments).
- [x] Implement Admin CRUD APIs & UI for Batches, Classes, and Subjects.
- [x] Implement Audit Log recording for all administrative mutations.
- [x] Implement Admin Overview dashboard connected to live database counts.
- [x] Verify RBAC & data isolation (teachers/students cannot mutate institution records).

**Acceptance:** Admin can manage all institution records and import students via CSV; all mutations are audit-logged and role-protected.

---

## Phase 3 — Question bank
- [x] Implement Question Bank CRUD (linked to Subjects).
- [x] Implement Question CRUD supporting single-answer MCQ, multi-select MCQ (explicit exact/partial rule), short text, and long descriptive questions.
- [x] Support code blocks, difficulty labels, marks, optional negative marks, optional `shuffle_options` toggle, and optional post-exam explanation.
- [x] Implement question status lifecycle (`draft`, `published`, `archived`) and question preview.
- [x] Enforce server-side projection so `correct_answer_json` and `is_correct` are never serialized to student endpoints.
- [x] Test validation, publishing rules, and answer-key isolation.

**Acceptance:** Admin can create, preview, publish, and archive questions; student APIs never expose correct answers or grading keys.

---

## Phase 4 — Examination management
- [x] Implement Exam CRUD (title, description/instructions, subject, question bank, schedule window, duration, total/passing marks, question selection count, randomization flags, previous-question navigation rule, negative marking, result release policy, configurable violation policy).
- [x] Implement Exam status transitions (`draft`, `scheduled`, `active`, `completed`, `archived`).
- [x] Implement Batch and individual Student exam assignments.
- [x] Implement Teacher invigilator assignments (`teacher_exam_assignments`).
- [x] Build Student Upcoming/Available/Completed exam list powered by server assignment checks.

**Acceptance:** Admin can configure, publish, and assign exams to batches/students and teachers; unassigned students cannot see or access exams.

---

## Phase 5 — QR check-in and teacher scanner
- [x] Implement cryptographically secure QR token generation (`crypto.randomBytes(32)`), SHA-256 token hashing (`qr_tokens.token_hash`), short TTL (default 120s), and single-use atomic redemption.
- [x] Invalidate prior unredeemed QR tokens on refresh with rate limiting.
- [x] Build Student Check-In page displaying large QR code, live server-synced expiry countdown, Refresh QR button, and real-time status (`PENDING_AUTHORIZATION` -> `AUTHORIZED`).
- [x] Build mobile-first Teacher QR Scanner (`html5-qrcode` rear-camera preference, torch toggle if supported, manual token entry fallback only when admin-enabled).
- [x] Implement `/api/teacher/qr/validate` and `/api/teacher/qr/authorize` with strict validation (token existence, expiry, unredeemed, teacher-to-exam assignment, student-to-exam assignment, exam window, no duplicate active session).
- [x] Build Teacher Student Verification Panel requiring explicit **Authorize** confirmation after inspecting student identity.
- [x] Emit WebSocket realtime updates when a student is authorized, backed by authoritative polling fallback.
- [x] Test expired, reused, wrong-exam, unassigned-teacher, and concurrent double-redemption race conditions.

**Acceptance:** Teacher can scan and explicitly authorize only eligible students for assigned exams; tokens are strictly single-use and atomic.

---

## Phase 6 — Examination engine
- [x] Implement `POST /api/exams/:examId/start` verifying `AUTHORIZED` status and exam window, setting authoritative `started_at` and `ends_at = min(started_at + duration, available_until)`.
- [x] Implement server-side seeded/random question selection & stable per-attempt persistence in `attempt_questions` (`display_order`, `option_order_json`).
- [x] Build distraction-free one-question-at-a-time Exam Interface (progress bar, question navigator respecting `allow_previous_navigation`, server-synced countdown timer, `Saving` / `Saved` / `Not synced` status, keyboard accessibility).
- [x] Implement debounced autosave (`PUT /api/sessions/:sessionId/answers/:questionId`) with monotonic version/timestamp guard, local offline draft queue, and reconnect state reconciliation.
- [x] Implement idempotent manual submission (`POST /api/sessions/:sessionId/submit`) and server-side deadline auto-submission sweep/guard.
- [x] Implement server-side objective MCQ grading (including optional negative marking) immediately upon submission.
- [x] Test page refresh stability, device clock tampering immunity, late-answer rejection, and offline reconnect sync.

**Acceptance:** Students complete exams one question at a time; refresh/reconnect preserves question order, answers, and server deadline; late submissions/answers are rejected.

---

## Phase 7 — Browser monitoring and incidents
- [x] Implement user-initiated fullscreen request on exam start with honest fallback messaging if denied/unsupported.
- [x] Implement observable browser monitoring (`visibilitychange`, `fullscreenchange`, cautious debounced `window` blur, `online`/`offline` connection state, and periodic server heartbeat).
- [x] Never implement covert webcam/mic recording, keylogging, or claims of OS lockdown; display clear disclosure to students.
- [x] Implement `POST /api/sessions/:sessionId/incidents` with Zod validation, cooldown/debounce, rate limiting, and server-side incident storage.
- [x] Enforce exam's configurable `violation_policy_json` (warning threshold -> automatic server-side transition to `SUSPENDED` at threshold; connection drops logged cleanly without false cheating accusations).
- [x] Build Teacher Live Monitoring & Incident Console showing student states (`PENDING_AUTHORIZATION`, `AUTHORIZED`, `IN_PROGRESS`, `SUSPENDED`, `SUBMITTED`, stale heartbeat) and incident logs.

**Acceptance:** Observable browser events are logged honestly, warnings and configurable suspensions trigger server-side, and connection interruptions do not falsely fail students.

---

## Phase 8 — Suspension, teacher reauthorization, and resumption
- [x] Enforce strict server-side session state machine (`PENDING_AUTHORIZATION`, `AUTHORIZED`, `IN_PROGRESS`, `SUSPENDED`, `RESUME_PENDING`, `SUBMITTED`, `AUTO_SUBMITTED`, `EXPIRED`, `CANCELLED`).
- [x] On `SUSPENDED`: block answer writes (HTTP 409), preserve all saved answers and original `ends_at` deadline, notify teacher and student via WebSocket.
- [x] Build Student Suspended Screen displaying saved-answer assurance, instructions to contact invigilator, and re-entry QR generation.
- [x] Implement teacher manual suspend (`POST /api/sessions/:sessionId/suspend`) and re-entry approval/rejection (`POST /api/sessions/:sessionId/resume`) with mandatory invigilation note and audit log.
- [x] Verify resumed session restores saved answers and continues under the original `ends_at` deadline; verify submitted/expired sessions cannot be reopened.

**Acceptance:** Suspended students cannot edit answers, keep all saved progress and original deadline, and resume seamlessly after teacher QR/review approval.

---

## Phase 9 — Results, grading, and reporting
- [x] Build Teacher/Admin Descriptive Grading Queue for short/long text answers with rubric/marks entry and audit logging.
- [x] Implement automatic total marks & pass/fail computation (`exam_results`).
- [x] Implement Exam Result Release controls (`result_release_at` / manual release toggle).
- [x] Build Student Results view (visible only after release; answer explanations shown only if configured post-exam).
- [x] Build Admin Results, Incident Summary, and Audit Log reports with sanitized CSV export.

**Acceptance:** Objective + descriptive scores calculate accurately, students only see released results for their own attempts, and CSV exports match database totals.

---

## Phase 10 - Security hardening, testing, documentation, and deployment
- [x] Enforce exam lockdown: automatic fullscreen acquisition, Keyboard Lock shortcut capture, non-dismissible fullscreen gate, copy/paste/shortcut guards, `beforeunload` navigation guard, and **immediate attempt termination** (`TERMINATED` + reason + audit log) when fullscreen is exited or the document is hidden. `WINDOW_BLUR` is logged/warned only; a fresh teacher QR scan is required to start a new attempt.
- [ ] Run comprehensive unit test suite covering all 20 critical test scenarios from Section 20.
- [ ] Run integration & concurrency tests (simultaneous QR double-redemption, 100 simulated concurrent check-ins/heartbeats/autosaves/submissions).
- [ ] Run Playwright E2E tests across desktop (`1440x900`) and mobile (`390x844`) viewports (Admin -> Teacher QR Auth -> Student Exam -> Fullscreen/visibility breach termination -> Fresh QR re-check-in -> Submission -> Grading -> Results).
- [ ] Audit security (`SECURITY.md`), database schema docs (`DATABASE_SCHEMA.md`), workflow docs (`EXAM_WORKFLOW.md`), testing docs (`TESTING.md`), deployment docs (`DEPLOYMENT.md`), and `README.md`.
- [ ] Finalize `SPINE.md` with verified results, known limitations, and free-tier capacity benchmarks.

**Acceptance:** All 20 Section 20 scenarios pass, ~100-student load benchmark documented, UI verified on desktop and mobile, and complete documentation delivered.
