# ExamLock — System Architecture

## 1. Architectural Overview & Stack Adaptation

The product specification recommends Next.js App Router + Supabase (PostgreSQL, Auth, RLS, Realtime). This repository is initialized on the **Vite 8 + React 19 + Express 4 + Tailwind CSS v4 + TypeScript** full-stack template running on port `3000`.

To preserve full compatibility with the runtime environment while upholding every functional, security, and scalability requirement in the specification:

| Layer | Specification Recommendation | Implemented Architecture | Rationale |
| :--- | :--- | :--- | :--- |
| **Frontend** | Next.js App Router + React + Tailwind | React 19 + Vite 8 + Tailwind CSS v4 SPA | Preserves native port-3000 AI Studio build/preview pipeline with responsive Role Portals (`/student/*`, `/teacher/*`, `/admin/*`). |
| **Backend API** | Next.js Route Handlers | Express 4 (`server.ts`) with Zod validation & TypeScript | Provides identical trusted server-side route boundaries, transactions, rate limiting, and atomic state transitions. |
| **Realtime** | Supabase Realtime | Native WebSocket server (`ws`) attached to Express HTTP server + HTTP polling fallback | Real server-pushed session authorization, suspension, and teacher monitoring events on port 3000 with zero external paid dependencies. |
| **Database & Migrations** | Supabase PostgreSQL + RLS | Authoritative PostgreSQL DDL + RLS migrations (`supabase/migrations/`) **plus** transactional persistence adapter (`node:sqlite` zero-config local runtime / optional Supabase PostgreSQL) | Enables immediate end-to-end execution and automated testing with zero external credentials, while keeping a clean schema parity path to Supabase PostgreSQL. |
| **Authentication** | Supabase Auth | Server-side `scrypt` password hashing + HMAC-signed session tokens (verified against active DB profile on every request) or Supabase Auth when `DB_DRIVER=supabase` | Supports CSV-imported student accounts, teacher/admin RBAC, inactive-user blocking, and multi-account Playwright testing at zero cost. |
| **QR Subsystem** | `qrcode` + `html5-qrcode` | `qrcode` (student display) + `html5-qrcode` (mobile rear-camera scanner) | Open-source, zero-cost, browser-native camera scanning with configurable manual fallback. |

---

## 2. System Boundaries & Trust Model

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Browser Clients (Chrome Desktop / Android Chrome / iOS WebKit)         │
│                                                                         │
│  ┌────────────────────┐  ┌────────────────────┐  ┌───────────────────┐  │
│  │ Student Portal     │  │ Teacher Scanner &  │  │ Admin Console     │  │
│  │ - Check-in QR      │  │   Monitor          │  │ - Institution CRUD│  │
│  │ - 1-Q Exam Engine  │  │ - html5-qrcode     │  │ - Question Banks  │  │
│  │ - Autosave Queue   │  │ - Identity Verify  │  │ - Exam Config     │  │
│  │ - Signal Monitor   │  │ - Re-entry Review  │  │ - Results & Audit │  │
│  └─────────┬──────────┘  └─────────┬──────────┘  └─────────┬─────────┘  │
└────────────┼───────────────────────┼───────────────────────┼────────────┘
             │ HTTPS / JSON + Bearer Session + WS (/ws)      │
┌────────────▼───────────────────────────────────────────────▼────────────┐
│ Trusted Server Boundary (Express server.ts on Port 3000)                │
│                                                                         │
│  1. Auth & RBAC Middleware (verify token, check profile.is_active)      │
│  2. Zod Input Validation & Rate Limiting (auth, QR, incidents)          │
│  3. Domain Services:                                                    │
│     - QR Token Service (randomBytes, SHA-256 hash, atomic redemption)   │
│     - Exam Session State Machine (strict transition table)              │
│     - Authoritative Clock & Deadline Enforcer                           │
│     - Attempt Randomizer & Grading Engine (never leaks answer keys)     │
│     - Incident Policy Engine & Audit Logger                             │
│  4. WebSocket Hub (room-scoped session/exam broadcasts)                 │
└────────────┬────────────────────────────────────────────────────────────┘
             │ Parameterized SQL / ACID Transactions
┌────────────▼────────────────────────────────────────────────────────────┐
│ Persistence Layer                                                       │
│  - Local zero-config: Node 22 SQLite (WAL mode, FK constraints, ACID)   │
│  - Production Supabase option: PostgreSQL + Row Level Security (RLS)    │
└─────────────────────────────────────────────────────────────────────────┘
```

### Non-Negotiable Security Invariants
1. **Never trust client state:** Client timers, local exam statuses, student IDs in request bodies, and role claims are never authoritative. Every endpoint derives identity from the verified session token and validates assignments in the database.
2. **Answer key isolation:** `questions.correct_answer_json` and `question_options.is_correct` are stripped at the repository/query boundary for all student-accessible endpoints.
3. **Atomic single-use QR tokens:** QR payloads carry an opaque random token (never student PII or passwords). The database stores only `SHA-256(token)`. Redemption executes inside a database transaction checking `redeemed_at IS NULL AND expires_at > now`, preventing concurrent double-redemption.
4. **Immutable deadlines across suspension:** Suspending a session preserves `ends_at`. Resumption never resets the timer unless a separate documented admin accommodation action is invoked.
5. **Honest browser monitoring:** ExamLock logs observable browser API events (`visibilitychange`, `fullscreenchange`, cautious `window` blur, connection state, server heartbeats) and enforces configurable warning/suspension thresholds. It never claims OS lockdown or uses covert camera/mic/keystroke capture.

---

## 3. Session State Machine

```
[No Session] ──(check-in)──▶ PENDING_AUTHORIZATION
                                  │
                     (teacher scans & confirms)
                                  ▼
                              AUTHORIZED
                                  │
                     (student clicks Start Exam)
                                  ▼
                             IN_PROGRESS ◀──────────────┐
                             │    │    │                │
         (violation limit /  │    │    │ (deadline      │ (teacher approves
          teacher suspend)   │    │    │  reached)      │  re-entry QR)
                             ▼    │    ▼                │
                         SUSPENDED│  AUTO_SUBMITTED     │
                             │    │                     │
              (student requests   │ (student submits)   │
               re-entry QR)  │    ▼                     │
                             └──▶ SUBMITTED             │
                                                        │
                     (teacher approves) ────────────────┘
```

Terminal states (`SUBMITTED`, `AUTO_SUBMITTED`, `EXPIRED`, `CANCELLED`) reject all answer writes and cannot be reopened via normal re-entry flows.

---

## 4. Database Schema Summary

Core tables (mirrored between SQLite runtime and PostgreSQL/Supabase migrations):
- **Identity & Institution:** `profiles`, `students`, `teachers`, `classes`, `batches`, `subjects`
- **Question Bank:** `question_banks`, `questions`, `question_options`
- **Examinations & Assignments:** `exams`, `exam_batch_assignments`, `exam_student_assignments`, `teacher_exam_assignments`
- **Runtime Sessions & Security:** `exam_sessions`, `qr_tokens`, `attempt_questions`, `answers`, `incidents`
- **Grading & Governance:** `exam_results`, `audit_logs`, `password_reset_tokens`

Key constraints:
- Unique partial index on `exam_sessions(exam_id, student_id)` for active/non-cancelled sessions so a student cannot hold two active sessions for the same exam.
- Unique constraint on `attempt_questions(session_id, question_id)` and `answers(session_id, question_id)`.
- Unique index on `qr_tokens(token_hash)`.

---

## 5. Scalability & Zero-Cost Capacity Plan (~100 Students)

- **Target load:** 100 concurrent students during a 60–90 minute exam window:
  - Check-in burst: ~100 QR generations + ~100 teacher scans over 5–10 minutes (~0.3–1 req/s).
  - Active exam steady state: Heartbeats every 20–30s (~3–5 req/s) + debounced answer saves (~2–10 req/s).
  - Submission burst: Up to ~100 submissions in final 60s (~2–5 req/s, idempotent).
- **Optimizations:**
  - SQLite WAL mode + indexed lookups (or Supabase PostgreSQL connection pooling) handles 100 concurrent clients easily with sub-10ms query latency.
  - Per-attempt questions are fetched once on exam start/resume; autosaves send only single-question deltas (`PUT /api/sessions/:id/answers/:questionId`).
  - WebSockets push authorization/suspension events without aggressive polling loops.
- **Free-Tier Limits & Risks:**
  - External free-tier hosts (e.g. Render/Vercel/Supabase free tiers) impose cold starts, pause inactive databases after 7 days, cap concurrent realtime sockets (200 on Supabase Free), and limit monthly egress.
  - Mitigation: Compact payloads, HTTP polling fallback when WS drops, pre-exam warm-up, and CSV/DB export backups prior to exam day.
