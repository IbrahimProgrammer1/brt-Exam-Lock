-- Phase 9: Descriptive Grading, Result Explanations Toggle & RLS

alter table public.exams
  add column if not exists show_explanations boolean not null default false;

create table if not exists public.descriptive_grades (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete restrict,
  awarded_marks numeric(6,2) not null check (awarded_marks >= 0),
  feedback text not null default '',
  graded_by uuid references public.profiles(id) on delete set null,
  graded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, question_id)
);

create index if not exists idx_descriptive_grades_session
  on public.descriptive_grades(session_id);

alter table public.descriptive_grades enable row level security;

create policy "descriptive_grades_select_scoped" on public.descriptive_grades
  for select using (
    public.current_user_role() = 'admin'
    or exists (
      select 1 from public.exam_sessions es
      join public.teacher_exam_assignments tea on tea.exam_id = es.exam_id
      join public.teachers t on t.id = tea.teacher_id
      where es.id = descriptive_grades.session_id and t.profile_id = auth.uid()
    )
    or exists (
      select 1 from public.exam_sessions es
      join public.students s on s.id = es.student_id
      join public.exam_results er on er.session_id = es.id
      where es.id = descriptive_grades.session_id
        and s.profile_id = auth.uid()
        and er.released_at is not null
        and er.released_at <= now()
    )
  );
