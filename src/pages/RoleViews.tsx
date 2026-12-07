import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { enterExamFullscreen } from '../lib/examLockdown';
import type {
  RoleOverviewResponse,
  StudentAssignedExamRecord,
  TeacherAssignedExamRecord,
} from '../shared/types';

function useRoleOverview(endpoint: string) {
  const { apiFetch } = useAuth();
  const [data, setData] = useState<RoleOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiFetch<RoleOverviewResponse>(endpoint)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load portal data.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch, endpoint]);

  return { data, loading, error };
}

function MetricCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">{value}</p>
    </div>
  );
}

export function AdminDashboardView({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const { user } = useAuth();
  const { data, loading, error } = useRoleOverview('/api/admin/overview');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Administrator Overview</h1>
        <p className="mt-1 text-sm text-slate-600">
          Signed in as {user?.fullName} · Institution administration workspace
        </p>
      </div>

      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <div key={idx} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      )}

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            <MetricCard label="Students" value={data.metrics.totalStudents ?? 0} />
            <MetricCard label="Teachers" value={data.metrics.totalTeachers ?? 0} />
            <MetricCard label="Batches" value={data.metrics.totalBatches ?? 0} />
            <MetricCard label="Subjects" value={data.metrics.totalSubjects ?? 0} />
            <MetricCard label="Active Exams" value={data.metrics.activeExams ?? 0} />
            <MetricCard label="Live Sessions" value={data.metrics.activeSessions ?? 0} />
          </div>

          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Recent Administrative & Security Activity
                </h2>
                <p className="text-xs text-slate-500">
                  Total recorded audit log entries:{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {data.recentAuditCount ?? 0}
                  </span>
                </p>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('/admin/audit-logs')}
                  className="text-xs font-semibold text-blue-900 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  View all logs
                </button>
              )}
            </div>

            {data.recentAudits && data.recentAudits.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-4 font-semibold">Timestamp</th>
                      <th className="py-2 pr-4 font-semibold">Actor</th>
                      <th className="py-2 pr-4 font-semibold">Action</th>
                      <th className="py-2 font-semibold">Entity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.recentAudits.map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-2.5 pr-4 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                          {new Date(entry.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-4 text-slate-800">{entry.actorName ?? 'System'}</td>
                        <td className="py-2.5 pr-4 font-mono text-slate-800">{entry.action}</td>
                        <td className="py-2.5 text-slate-600">{entry.entityType}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">No audit entries recorded yet.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function TeacherDashboardView({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const { user, apiFetch } = useAuth();
  const { data, loading, error } = useRoleOverview('/api/teacher/overview');
  const [exams, setExams] = useState<TeacherAssignedExamRecord[]>([]);
  const [examsLoading, setExamsLoading] = useState(true);
  const [examsError, setExamsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setExamsLoading(true);
    setExamsError(null);
    apiFetch<{ items: TeacherAssignedExamRecord[] }>('/api/teacher/exams')
      .then((res) => {
        if (active) setExams(res.items);
      })
      .catch((err) => {
        if (active) setExamsError(err instanceof Error ? err.message : 'Unable to load assigned examinations.');
      })
      .finally(() => {
        if (active) setExamsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch]);

  const statusText: Record<TeacherAssignedExamRecord['status'], { label: string; className: string }> = {
    draft: { label: 'Draft', className: 'text-amber-700' },
    scheduled: { label: 'Scheduled', className: 'text-blue-800' },
    active: { label: 'Active', className: 'text-emerald-700' },
    completed: { label: 'Completed', className: 'text-slate-700' },
    archived: { label: 'Archived', className: 'text-slate-500' },
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Invigilator Workspace</h1>
        <p className="mt-1 text-sm text-slate-600">
          {user?.fullName} {user?.employeeNumber ? `· ${user.employeeNumber}` : ''}
        </p>
      </div>

      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" aria-busy="true">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      )}

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <MetricCard label="Assigned Examinations" value={data.metrics.assignedExams ?? 0} />
            <MetricCard label="Pending Authorizations / Reviews" value={data.metrics.pendingVerifications ?? 0} />
          </div>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Assigned Examinations
                </h2>
                <p className="text-xs text-slate-500">
                  Select an examination to open the QR scanner and verification queue
                </p>
              </div>
              {onNavigate && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigate('/teacher/grading')}
                    className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  >
                    Descriptive Grading
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/teacher/incidents')}
                    className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  >
                    Live Session Monitor
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/teacher/scanner')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                  >
                    Open QR Scanner
                  </button>
                </div>
              )}
            </div>

            {examsError && (
              <div role="alert" className="m-6 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
                {examsError}
              </div>
            )}

            {examsLoading && exams.length === 0 ? (
              <div className="p-6 space-y-3" aria-busy="true">
                {[0, 1].map((idx) => (
                  <div key={idx} className="h-20 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : exams.length === 0 ? (
              <div className="p-6 text-sm text-slate-600">
                No scheduled or active examinations are assigned to your invigilator account yet. Once an administrator assigns an examination, QR authorization and live session monitoring will appear here.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {exams.map((exam) => {
                  const statusInfo = statusText[exam.status];
                  const durationMins = Math.round(exam.durationSeconds / 60);
                  return (
                    <li key={exam.id} className="p-5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className={`font-semibold ${statusInfo.className}`}>{statusInfo.label}</span>
                          <span className="font-mono text-slate-700">
                            · {exam.subjectCode ?? 'SUBJECT'}
                          </span>
                          <span className="text-slate-600">· {exam.subjectName}</span>
                        </div>
                        <span className="text-xs font-mono text-slate-600 tabular-nums">
                          {exam.assignedStudentsCount} eligible students
                        </span>
                      </div>

                      <h3 className="font-display text-base font-bold text-slate-900">{exam.title}</h3>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                        <span className="font-mono tabular-nums">
                          {new Date(exam.availableFrom).toLocaleString()} –{' '}
                          {new Date(exam.availableUntil).toLocaleString()}
                        </span>
                        <span className="font-mono tabular-nums">· {durationMins} min</span>
                        <span className="font-mono tabular-nums">
                          · {exam.questionsToSelect} questions · {exam.totalMarks} marks
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                          <span className="font-mono tabular-nums">
                            Pending auth: {exam.pendingAuthorizationCount} · In progress: {exam.inProgressCount} · Suspended: {exam.suspendedCount}
                          </span>
                          <span>
                            · Permissions: {exam.canSuspend ? 'Can suspend' : 'View only'}
                            {exam.canResume ? ' · Can resume' : ''}
                          </span>
                        </div>
                        {onNavigate && exam.status !== 'draft' && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onNavigate(`/teacher/grading?examId=${exam.id}`)}
                              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                            >
                              Grade Descriptive
                            </button>
                            {(exam.status === 'active' || exam.status === 'scheduled') && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onNavigate(`/teacher/incidents?examId=${exam.id}`)}
                                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                                >
                                  Live Monitor
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onNavigate(`/teacher/scanner?examId=${exam.id}`)}
                                  className="px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 whitespace-nowrap cursor-pointer"
                                >
                                  Scan Check-Ins
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function StudentDashboardView({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const { user, apiFetch } = useAuth();
  const { data, loading, error } = useRoleOverview('/api/student/overview');
  const [exams, setExams] = useState<StudentAssignedExamRecord[]>([]);
  const [examsLoading, setExamsLoading] = useState(true);
  const [examsError, setExamsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setExamsLoading(true);
    setExamsError(null);
    apiFetch<{ items: StudentAssignedExamRecord[] }>('/api/student/exams')
      .then((res) => {
        if (active) setExams(res.items);
      })
      .catch((err) => {
        if (active) setExamsError(err instanceof Error ? err.message : 'Unable to load assigned examinations.');
      })
      .finally(() => {
        if (active) setExamsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch]);

  const windowStatusLabel: Record<StudentAssignedExamRecord['availabilityWindow'], { label: string; className: string }> = {
    open: { label: 'Open now', className: 'text-emerald-700' },
    upcoming: { label: 'Upcoming', className: 'text-blue-800' },
    closed: { label: 'Window closed', className: 'text-slate-500' },
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Student Examination Portal</h1>
        <p className="mt-1 text-sm text-slate-600">
          {user?.fullName}
          {user?.studentNumber ? ` · Student ID ${user.studentNumber}` : ''}
          {user?.batchName ? ` · ${user.batchName}` : ''}
        </p>
      </div>

      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" aria-busy="true">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      )}

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <MetricCard label="Assigned Active / Scheduled Exams" value={data.metrics.assignedExams ?? 0} />
            <MetricCard label="Submitted Attempts" value={data.metrics.completedAttempts ?? 0} />
          </div>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Upcoming, Available &amp; Completed Examinations
                </h2>
                <p className="text-xs text-slate-500">
                  Examinations assigned directly to you or your batch
                </p>
              </div>
              <span className="text-xs text-slate-500">
                Open QR check-in when an exam is active
              </span>
            </div>

            {examsError && (
              <div role="alert" className="m-6 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
                {examsError}
              </div>
            )}

            {examsLoading && exams.length === 0 ? (
              <div className="p-6 space-y-3" aria-busy="true">
                {[0, 1].map((idx) => (
                  <div key={idx} className="h-20 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : exams.length === 0 ? (
              <div className="p-6 text-sm text-slate-600">
                You have no examinations scheduled at this time. When an examination is assigned to your batch or student record, you will be able to open QR check-in here for invigilator authorization.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {exams.map((exam) => {
                  const winInfo = windowStatusLabel[exam.availabilityWindow];
                  const durationMins = Math.round(exam.durationSeconds / 60);

                  return (
                    <li key={exam.id} className="p-5 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                            <span className={`font-semibold ${winInfo.className}`}>{winInfo.label}</span>
                            <span className="font-mono text-slate-700">
                              · {exam.subjectCode ?? 'SUBJECT'}
                            </span>
                            <span className="text-slate-600">· {exam.subjectName}</span>
                            {exam.sessionStatus && (
                              <span className="font-mono text-slate-600">· Session: {exam.sessionStatus}</span>
                            )}
                          </div>

                          <h3 className="font-display text-base font-bold text-slate-900">{exam.title}</h3>

                          {exam.description && (
                            <p className="text-xs text-slate-600">{exam.description}</p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            <span className="font-mono tabular-nums">
                              {new Date(exam.availableFrom).toLocaleString()} –{' '}
                              {new Date(exam.availableUntil).toLocaleString()}
                            </span>
                            <span className="font-mono tabular-nums">· {durationMins} min</span>
                            <span className="font-mono tabular-nums">
                              · {exam.questionsToSelect} questions · {exam.totalMarks} marks (pass {exam.passingMarks})
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                            <span>
                              {exam.requireFullscreen
                                ? 'Fullscreen requested on start'
                                : 'Standard browser window'}
                            </span>
                            <span>
                              · {exam.allowPreviousNavigation
                                ? 'Previous-question navigation allowed'
                                : 'Forward-only question navigation'}
                            </span>
                          </div>

                          {exam.instructions && (
                            <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                              {exam.instructions}
                            </p>
                          )}
                        </div>

                        <div className="shrink-0">
                          {(() => {
                            const attemptClosed =
                              exam.sessionStatus === 'SUBMITTED' ||
                              exam.sessionStatus === 'AUTO_SUBMITTED' ||
                              exam.sessionStatus === 'EXPIRED';
                            const withinCheckInWindow =
                              exam.status === 'active' &&
                              exam.availabilityWindow !== 'closed' &&
                              (exam.availabilityWindow === 'open' ||
                                Date.now() >= Date.parse(exam.availableFrom) - 15 * 60 * 1000);

                            if (attemptClosed) {
                              if (exam.resultsReleased && onNavigate) {
                                return (
                                  <button
                                    type="button"
                                    onClick={() => onNavigate('/student/results')}
                                    className="px-4 py-2.5 min-h-[40px] text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 whitespace-nowrap cursor-pointer"
                                  >
                                    View Results
                                  </button>
                                );
                              }
                              return (
                                <span className="inline-block px-3.5 py-2 text-xs font-semibold text-slate-600 bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap">
                                  Attempt {exam.sessionStatus}
                                </span>
                              );
                            }

                            if (withinCheckInWindow && onNavigate) {
                              if (exam.sessionStatus === 'IN_PROGRESS' && exam.sessionId) {
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void enterExamFullscreen();
                                      onNavigate(`/student/exam/${exam.sessionId}`);
                                    }}
                                    className="px-4 py-2.5 min-h-[40px] text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap cursor-pointer"
                                  >
                                    Open Examination
                                  </button>
                                );
                              }
                              const label =
                                exam.sessionStatus === 'AUTHORIZED'
                                  ? 'Start Examination'
                                  : 'Open QR Check-In';
                              return (
                                <button
                                  type="button"
                                  onClick={() => onNavigate(`/student/check-in/${exam.id}`)}
                                  className="px-4 py-2.5 min-h-[40px] text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                                >
                                  {label}
                                </button>
                              );
                            }

                            return (
                              <button
                                type="button"
                                disabled
                                className="px-3.5 py-2 text-xs font-semibold text-slate-500 bg-slate-100 border border-slate-200 rounded-lg cursor-not-allowed whitespace-nowrap"
                              >
                                {exam.availabilityWindow === 'closed'
                                  ? 'Closed'
                                  : exam.status === 'scheduled' || exam.availabilityWindow === 'upcoming'
                                    ? 'Scheduled'
                                    : 'Unavailable'}
                              </button>
                            );
                          })()}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function AccountSecurityView() {
  const { apiFetch } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setSuccess('Password updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Account Security</h1>
        <p className="mt-1 text-sm text-slate-600">Update your ExamLock account password.</p>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl p-6">
        {error && (
          <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}
        {success && (
          <div role="status" className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
            {success}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="curr-pw" className="block text-sm font-medium text-slate-700">
              Current password
            </label>
            <input
              id="curr-pw"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            />
          </div>
          <div>
            <label htmlFor="new-pw" className="block text-sm font-medium text-slate-700">
              New password (minimum 8 characters)
            </label>
            <input
              id="new-pw"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="py-2.5 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'Updating...' : 'Update password'}
          </button>
        </form>
      </section>
    </div>
  );
}

export function ForbiddenView({ onReturnHome }: { onReturnHome: () => void }) {
  return (
    <div className="max-w-lg bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex items-center gap-2 text-red-700">
        <ShieldAlert className="w-5 h-5" aria-hidden="true" />
        <h1 className="font-display text-lg font-bold text-slate-900">Access Restricted</h1>
      </div>
      <p className="text-sm text-slate-600">
        Your current account role does not have permission to view this area.
      </p>
      <button
        type="button"
        onClick={onReturnHome}
        className="py-2 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 cursor-pointer"
      >
        Return to your dashboard
      </button>
    </div>
  );
}
