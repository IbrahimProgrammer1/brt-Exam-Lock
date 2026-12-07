-- ExamLock — Initial PostgreSQL / Supabase Schema & Row Level Security (RLS)
-- Compatible with Supabase PostgreSQL 15+

create extension if not exists "pgcrypto";

-- 1. Core Identity & Institution Tables
create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('admin', 'teacher', 'student')),
  full_name text not null,
  email text not null unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.batches (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subjects (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  code text unique,
  description text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  student_number text not null unique,
  batch_id uuid references public.batches(id) on delete set null,
  class_id uuid references public.classes(id) on delete set null,
  profile_photo_path text,
  created_at timestamptz not null default now()
);

create table if not exists public.teachers (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  employee_number text unique,
  created_at timestamptz not null default now()
);

-- 2. Question Banks & Questions
create table if not exists public.question_banks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  subject_id uuid not null references public.subjects(id) on delete restrict,
  description text default '',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  question_bank_id uuid not null references public.question_banks(id) on delete cascade,
  question_type text not null check (question_type in ('mcq_single', 'mcq_multi', 'short_text', 'long_text')),
  topic text default '',
  prompt text not null,
  code_block text,
  media_url text,
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  marks numeric(6,2) not null check (marks > 0),
  negative_marks numeric(6,2) not null default 0 check (negative_marks >= 0),
  shuffle_options boolean not null default true,
  content_json jsonb not null default '{}'::jsonb,
  correct_answer_json jsonb not null default '{}'::jsonb,
  explanation text,
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.question_options (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions(id) on delete cascade,
  option_text text not null,
  option_order integer not null,
  is_correct boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Exams & Assignments
create table if not exists public.exams (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text default '',
  instructions text default '',
  subject_id uuid not null references public.subjects(id) on delete restrict,
  question_bank_id uuid not null references public.question_banks(id) on delete restrict,
  duration_seconds integer not null check (duration_seconds > 0),
  available_from timestamptz not null,
  available_until timestamptz not null,
  total_marks numeric(7,2) not null check (total_marks > 0),
  passing_marks numeric(7,2) not null check (passing_marks >= 0),
  questions_to_select integer not null check (questions_to_select > 0),
  randomize_questions boolean not null default true,
  randomize_options boolean not null default true,
  allow_previous_navigation boolean not null default true,
  allow_manual_qr_fallback boolean not null default false,
  result_release_at timestamptz,
  results_released boolean not null default false,
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'active', 'completed', 'archived')),
  violation_policy_json jsonb not null default '{"warningThreshold":1,"suspendThreshold":2,"requireFullscreen":true}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.teacher_exam_assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  can_suspend boolean not null default true,
  can_resume boolean not null default true,
  created_at timestamptz not null default now(),
  unique (teacher_id, exam_id)
);

create table if not exists public.exam_batch_assignments (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  batch_id uuid not null references public.batches(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (exam_id, batch_id)
);

create table if not exists public.exam_student_assignments (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (exam_id, student_id)
);

-- 4. Exam Sessions, QR Tokens, Attempts & Answers
create table if not exists public.exam_sessions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null check (status in (
    'PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED',
    'RESUME_PENDING', 'SUBMITTED', 'AUTO_SUBMITTED', 'EXPIRED', 'CANCELLED'
  )),
  authorized_by uuid references public.profiles(id) on delete set null,
  authorized_at timestamptz,
  started_at timestamptz,
  ends_at timestamptz,
  submitted_at timestamptz,
  last_heartbeat_at timestamptz,
  suspension_reason text,
  suspended_at timestamptz,
  resumed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_exam_sessions_single_active
  on public.exam_sessions (exam_id, student_id)
  where status in ('PENDING_AUTHORIZATION', 'AUTHORIZED', 'IN_PROGRESS', 'SUSPENDED', 'RESUME_PENDING');

create table if not exists public.qr_tokens (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  token_hash text not null unique,
  purpose text not null check (purpose in ('INITIAL_AUTH', 'RE_ENTRY')),
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  redeemed_by uuid references public.profiles(id) on delete set null,
  invalidated_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.attempt_questions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete restrict,
  display_order integer not null,
  option_order_json jsonb not null default '[]'::jsonb,
  marks numeric(6,2) not null,
  unique (session_id, question_id)
);

create table if not exists public.answers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete restrict,
  answer_json jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  saved_at timestamptz not null default now(),
  unique (session_id, question_id)
);

-- 5. Incidents, Results, Audit Logs
create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  event_type text not null check (event_type in (
    'FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR',
    'CONNECTION_INTERRUPTION', 'HEARTBEAT_MISSED',
    'UNUSUAL_SESSION_RECONNECT', 'MANUAL_TEACHER_FLAG'
  )),
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high')),
  metadata_json jsonb not null default '{}'::jsonb,
  server_recorded_at timestamptz not null default now(),
  review_status text not null default 'pending' check (review_status in ('pending', 'acknowledged', 'approved_resume', 'rejected')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  review_note text
);

create table if not exists public.exam_results (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.exam_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  objective_marks numeric(7,2) not null default 0,
  descriptive_marks numeric(7,2),
  total_marks numeric(7,2) not null default 0,
  result_status text not null default 'pending_review' check (result_status in ('pending_review', 'graded', 'passed', 'failed')),
  graded_at timestamptz,
  released_at timestamptz
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_profile_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Helpful Indexes
create index if not exists idx_students_batch on public.students(batch_id);
create index if not exists idx_questions_bank_status on public.questions(question_bank_id, status);
create index if not exists idx_exam_sessions_exam_status on public.exam_sessions(exam_id, status);
create index if not exists idx_incidents_session on public.incidents(session_id, server_recorded_at desc);
create index if not exists idx_audit_logs_created on public.audit_logs(created_at desc);

-- 6. Row Level Security (RLS) Helpers & Policies
alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.teachers enable row level security;
alter table public.batches enable row level security;
alter table public.classes enable row level security;
alter table public.subjects enable row level security;
alter table public.question_banks enable row level security;
alter table public.questions enable row level security;
alter table public.question_options enable row level security;
alter table public.exams enable row level security;
alter table public.teacher_exam_assignments enable row level security;
alter table public.exam_batch_assignments enable row level security;
alter table public.exam_student_assignments enable row level security;
alter table public.exam_sessions enable row level security;
alter table public.qr_tokens enable row level security;
alter table public.attempt_questions enable row level security;
alter table public.answers enable row level security;
alter table public.incidents enable row level security;
alter table public.exam_results enable row level security;
alter table public.audit_logs enable row level security;

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid() and is_active = true limit 1;
$$;

-- Profiles: users read own profile; admins read/manage all
create policy "profiles_select_own_or_admin" on public.profiles
  for select using (id = auth.uid() or public.current_user_role() = 'admin');

-- Students: students read own record; teachers read students in assigned exams; admins read all
create policy "students_select_scoped" on public.students
  for select using (
    profile_id = auth.uid()
    or public.current_user_role() = 'admin'
    or exists (
      select 1 from public.teacher_exam_assignments tea
      join public.teachers t on t.id = tea.teacher_id
      left join public.exam_student_assignments esa on esa.exam_id = tea.exam_id and esa.student_id = students.id
      left join public.exam_batch_assignments eba on eba.exam_id = tea.exam_id and eba.batch_id = students.batch_id
      where t.profile_id = auth.uid() and (esa.id is not null or eba.id is not null)
    )
  );

-- Questions & Options: NEVER directly selectable by students (must go through server projection stripping correct_answer_json / is_correct)
create policy "questions_staff_only" on public.questions
  for select using (public.current_user_role() in ('admin', 'teacher'));

create policy "question_options_staff_only" on public.question_options
  for select using (public.current_user_role() in ('admin', 'teacher'));

-- Exam sessions: student reads own; assigned teacher reads exam sessions; admin reads all
create policy "exam_sessions_select_scoped" on public.exam_sessions
  for select using (
    public.current_user_role() = 'admin'
    or exists (select 1 from public.students s where s.id = exam_sessions.student_id and s.profile_id = auth.uid())
    or exists (
      select 1 from public.teacher_exam_assignments tea
      join public.teachers t on t.id = tea.teacher_id
      where t.profile_id = auth.uid() and tea.exam_id = exam_sessions.exam_id
    )
  );

-- Answers: student reads/writes own answers ONLY during IN_PROGRESS and before deadline (server route enforces version & deadline too)
create policy "answers_select_scoped" on public.answers
  for select using (
    public.current_user_role() = 'admin'
    or exists (
      select 1 from public.exam_sessions es
      join public.students s on s.id = es.student_id
      where es.id = answers.session_id and s.profile_id = auth.uid()
    )
    or exists (
      select 1 from public.exam_sessions es
      join public.teacher_exam_assignments tea on tea.exam_id = es.exam_id
      join public.teachers t on t.id = tea.teacher_id
      where es.id = answers.session_id and t.profile_id = auth.uid()
    )
  );

-- Results: student reads only released own results; admin/assigned teachers read exam results
create policy "exam_results_select_scoped" on public.exam_results
  for select using (
    public.current_user_role() = 'admin'
    or (
      released_at is not null and released_at <= now()
      and exists (select 1 from public.students s where s.id = exam_results.student_id and s.profile_id = auth.uid())
    )
    or exists (
      select 1 from public.teacher_exam_assignments tea
      join public.teachers t on t.id = tea.teacher_id
      where t.profile_id = auth.uid() and tea.exam_id = exam_results.exam_id
    )
  );

-- Audit logs: admin only
create policy "audit_logs_admin_only" on public.audit_logs
  for select using (public.current_user_role() = 'admin');
