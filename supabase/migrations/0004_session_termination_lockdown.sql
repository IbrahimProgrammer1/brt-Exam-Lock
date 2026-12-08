-- Phase 10 lockdown hardening: examinations are terminated (not suspended) when
-- a candidate leaves fullscreen or the document becomes hidden. A terminated
-- attempt can only be retried after a fresh teacher QR authorization.

alter table public.exam_sessions
  add column if not exists terminated_at timestamptz;

alter table public.exam_sessions
  add column if not exists termination_reason text;

-- Broaden the status check to include TERMINATED. The inline column check in
-- 0001_initial_schema.sql is auto-named exam_sessions_status_check.
alter table public.exam_sessions
  drop constraint if exists exam_sessions_status_check;

alter table public.exam_sessions
  add constraint exam_sessions_status_check check (status in (
    'PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED',
    'RESUME_PENDING', 'TERMINATED', 'SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED', 'CANCELLED'
  ));
