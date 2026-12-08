import { useCallback, useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AcademicsPage } from './pages/admin/AcademicsPage';
import { AuditLogsPage } from './pages/admin/AuditLogsPage';
import { ExamsPage } from './pages/admin/ExamsPage';
import { QuestionBanksPage } from './pages/admin/QuestionBanksPage';
import { ResultsReportsPage } from './pages/admin/ResultsReportsPage';
import { StudentsPage } from './pages/admin/StudentsPage';
import { TeachersPage } from './pages/admin/TeachersPage';
import { LoginPage } from './pages/LoginPage';
import {
  AccountSecurityView,
  AdminDashboardView,
  ForbiddenView,
  StudentDashboardView,
  TeacherDashboardView,
} from './pages/RoleViews';
import { ExamSessionView } from './pages/student/ExamSessionView';
import { QrCheckInView } from './pages/student/QrCheckInView';
import { StudentResultsView } from './pages/student/StudentResultsView';
import { GradingQueueView } from './pages/teacher/GradingQueueView';
import { MonitoringView } from './pages/teacher/MonitoringView';
import { QrScannerView } from './pages/teacher/QrScannerView';
import type { UserRole } from './shared/types';

function defaultDashboardPath(role: UserRole): string {
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'teacher') return '/teacher/dashboard';
  return '/student/dashboard';
}

function ExamLockRouter() {
  const { user, logout } = useAuth();
  const [locationState, setLocationState] = useState<{ path: string; search: string }>(() => ({
    path: window.location.pathname || '/',
    search: window.location.search || '',
  }));

  const path = locationState.path;

  const navigate = useCallback((nextTarget: string) => {
    const parsed = new URL(nextTarget, window.location.origin);
    const fullNext = `${parsed.pathname}${parsed.search}`;
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (currentFull !== fullNext) {
      window.history.pushState({}, '', fullNext);
    }
    setLocationState({ path: parsed.pathname || '/', search: parsed.search || '' });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        path: window.location.pathname || '/',
        search: window.location.search || '',
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!user && path !== '/login') {
      window.history.replaceState({}, '', '/login');
      setLocationState({ path: '/login', search: '' });
    } else if (user && (path === '/' || path === '/login')) {
      const target = defaultDashboardPath(user.role);
      window.history.replaceState({}, '', target);
      setLocationState({ path: target, search: '' });
    }
  }, [user, path]);

  if (!user) {
    return <LoginPage onSuccessNavigate={navigate} />;
  }

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  if (user.role === 'student' && path.startsWith('/student/exam/')) {
    const sessionId = decodeURIComponent(path.slice('/student/exam/'.length)).split('/')[0];
    if (sessionId) {
      return (
        <ExamSessionView
          sessionId={sessionId}
          onBackToDashboard={() => navigate('/student/dashboard')}
          onReturnToCheckIn={(examId) =>
            navigate(`/student/check-in/${encodeURIComponent(examId)}?closed=fullscreen`)
          }
        />
      );
    }
  }

  const renderContent = () => {
    if (path === '/account/security') {
      return <AccountSecurityView />;
    }
    if (path.startsWith('/admin')) {
      if (user.role !== 'admin') {
        return <ForbiddenView onReturnHome={() => navigate(defaultDashboardPath(user.role))} />;
      }
      if (path === '/admin/students') return <StudentsPage />;
      if (path === '/admin/teachers') return <TeachersPage />;
      if (path === '/admin/academics') return <AcademicsPage />;
      if (path === '/admin/question-banks') return <QuestionBanksPage />;
      if (path === '/admin/exams') return <ExamsPage />;
      if (path === '/admin/results') return <ResultsReportsPage />;
      if (path === '/admin/audit-logs') return <AuditLogsPage />;
      return <AdminDashboardView onNavigate={navigate} />;
    }
    if (path.startsWith('/teacher')) {
      if (user.role !== 'teacher') {
        return <ForbiddenView onReturnHome={() => navigate(defaultDashboardPath(user.role))} />;
      }
      if (path === '/teacher/scanner') {
        const examIdParam = new URLSearchParams(locationState.search).get('examId') ?? undefined;
        return <QrScannerView initialExamId={examIdParam} />;
      }
      if (path === '/teacher/incidents') {
        const examIdParam = new URLSearchParams(locationState.search).get('examId') ?? undefined;
        return <MonitoringView initialExamId={examIdParam} onNavigate={navigate} />;
      }
      if (path === '/teacher/grading') {
        const examIdParam = new URLSearchParams(locationState.search).get('examId') ?? undefined;
        return <GradingQueueView initialExamId={examIdParam} />;
      }
      return <TeacherDashboardView onNavigate={navigate} />;
    }
    if (path.startsWith('/student')) {
      if (user.role !== 'student') {
        return <ForbiddenView onReturnHome={() => navigate(defaultDashboardPath(user.role))} />;
      }
      if (path === '/student/results') {
        return <StudentResultsView />;
      }
      if (path.startsWith('/student/check-in/')) {
        const examId = decodeURIComponent(path.slice('/student/check-in/'.length)).split('/')[0];
        if (examId) {
          return (
            <QrCheckInView
              examId={examId}
              onBack={() => navigate('/student/dashboard')}
              onStartSession={(sessionId) => navigate(`/student/exam/${sessionId}`)}
            />
          );
        }
      }
      return <StudentDashboardView onNavigate={navigate} />;
    }

    return <ForbiddenView onReturnHome={() => navigate(defaultDashboardPath(user.role))} />;
  };

  return (
    <AppShell user={user} currentPath={path} onNavigate={navigate} onLogout={handleLogout}>
      {renderContent()}
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ExamLockRouter />
    </AuthProvider>
  );
}
