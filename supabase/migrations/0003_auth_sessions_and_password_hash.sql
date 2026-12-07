-- ExamLock — Migration 0003: Auth Sessions, Password Hash & Migration Tracking
-- Ensures Supabase PostgreSQL schema matches every backend runtime table and column.

create table if not exists public.schema_migrations (
  version integer primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists password_hash text not null default '';

create table if not exists public.auth_sessions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  user_agent text,
  ip_address text,
  created_at timestamptz not null default now()
);

create index if not exists idx_auth_sessions_profile
  on public.auth_sessions(profile_id, revoked_at);

alter table public.schema_migrations enable row level security;
alter table public.auth_sessions enable row level security;
