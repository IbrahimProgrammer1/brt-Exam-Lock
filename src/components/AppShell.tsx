import React, { useState } from 'react';
import {
  BookOpen,
  CheckSquare,
  ClipboardCheck,
  FileSpreadsheet,
  GraduationCap,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  ShieldAlert,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, UserRole } from '../shared/types';

export interface NavItem {
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
}

const ROLE_NAV: Record<UserRole, NavItem[]> = {
  admin: [
    { label: 'Overview', path: '/admin/dashboard', icon: LayoutDashboard },
    { label: 'Students', path: '/admin/students', icon: Users },
    { label: 'Teachers', path: '/admin/teachers', icon: UserCog },
    { label: 'Batches & Subjects', path: '/admin/academics', icon: Layers },
    { label: 'Question Banks', path: '/admin/question-banks', icon: BookOpen },
    { label: 'Examinations', path: '/admin/exams', icon: ClipboardCheck },
    { label: 'Results & Reports', path: '/admin/results', icon: FileSpreadsheet },
    { label: 'Audit Logs', path: '/admin/audit-logs', icon: History },
    { label: 'Account Security', path: '/account/security', icon: KeyRound },
  ],
  teacher: [
    { label: 'Invigilator Home', path: '/teacher/dashboard', icon: LayoutDashboard },
    { label: 'QR Scanner', path: '/teacher/scanner', icon: QrCode },
    { label: 'Session Monitor', path: '/teacher/incidents', icon: ShieldAlert },
    { label: 'Descriptive Grading', path: '/teacher/grading', icon: CheckSquare },
    { label: 'Account Security', path: '/account/security', icon: KeyRound },
  ],
  student: [
    { label: 'My Examinations', path: '/student/dashboard', icon: GraduationCap },
    { label: 'Results', path: '/student/results', icon: FileSpreadsheet },
    { label: 'Account Security', path: '/account/security', icon: KeyRound },
  ],
};

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Administrator',
  teacher: 'Teacher / Invigilator',
  student: 'Student',
};

interface AppShellProps {
  user: AuthUser;
  currentPath: string;
  onNavigate: (path: string) => void;
  onLogout: () => Promise<void>;
  children: React.ReactNode;
}

export function AppShell({ user, currentPath, onNavigate, onLogout, children }: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const navItems = ROLE_NAV[user.role];

  const handleNavClick = (item: NavItem) => {
    if (item.disabled) return;
    onNavigate(item.path);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar — 3-zone contract */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-8">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href={navItems[0]?.path || '/'}
            onClick={(e) => {
              e.preventDefault();
              if (navItems[0]) onNavigate(navItems[0].path);
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ExamLock
          </a>
        </div>

        <nav
          aria-label="Primary role navigation"
          className="hidden md:flex items-center gap-6 text-sm text-slate-600"
        >
          <span className="whitespace-nowrap shrink-0 font-medium text-slate-900">
            {ROLE_LABELS[user.role]}
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="truncate max-w-[220px] text-slate-600">{user.fullName}</span>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex max-w-[1440px] w-full mx-auto">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white px-4 py-6">
          <div className="mb-6 px-3">
            <p className="text-xs font-medium text-slate-500">Signed in account</p>
            <p className="mt-1 text-sm font-semibold text-slate-900 truncate">{user.fullName}</p>
            <p className="text-xs text-slate-500 truncate">{user.email}</p>
            {user.studentNumber && (
              <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
                ID: {user.studentNumber}
              </p>
            )}
            {user.employeeNumber && (
              <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
                Staff: {user.employeeNumber}
              </p>
            )}
          </div>

          <nav aria-label="Portal sections" className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = currentPath === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  disabled={item.disabled}
                  onClick={() => handleNavClick(item)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                    active
                      ? 'bg-blue-900 text-white'
                      : item.disabled
                        ? 'text-slate-400 cursor-not-allowed'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 cursor-pointer'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.disabled && (
                    <span className="text-[11px] font-normal text-slate-400 shrink-0">Next</span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden fixed inset-0 z-40 flex">
            <div
              className="fixed inset-0 bg-slate-900/30"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <aside className="relative z-50 w-72 max-w-[85vw] bg-white border-r border-slate-200 p-4 flex flex-col">
              <div className="flex items-center justify-between pb-4 border-b border-slate-200">
                <span className="font-display text-base font-bold text-slate-900">ExamLock</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation"
                  className="p-2 rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="py-4 border-b border-slate-200">
                <p className="text-sm font-semibold text-slate-900">{user.fullName}</p>
                <p className="text-xs text-slate-500">
                  {ROLE_LABELS[user.role]} · {user.email}
                </p>
              </div>
              <nav aria-label="Mobile navigation" className="mt-4 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = currentPath === item.path;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      disabled={item.disabled}
                      onClick={() => handleNavClick(item)}
                      className={`w-full flex items-center justify-between gap-3 px-3 py-3 rounded-lg text-sm font-medium text-left ${
                        active
                          ? 'bg-blue-900 text-white'
                          : item.disabled
                            ? 'text-slate-400 cursor-not-allowed'
                            : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{item.label}</span>
                      </span>
                      {item.disabled && <span className="text-xs text-slate-400">Next</span>}
                    </button>
                  );
                })}
              </nav>
            </aside>
          </div>
        )}

        {/* Main Content Area */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
