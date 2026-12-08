import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExamSocket } from '../../hooks/useExamSocket';
import type {
  ExamSessionStatus,
  IncidentEventType,
  IncidentSeverity,
  TeacherAssignedExamRecord,
  TeacherExamMonitorSnapshot,
  TeacherIncidentRecord,
  TeacherMonitorSessionItem,
  WsServerEvent,
} from '../../shared/types';

type SessionFilterTab = 'all' | 'in_progress' | 'stale' | 'suspended' | 'checkin' | 'submitted';

const SESSION_STATUS_META: Record<ExamSessionStatus, { label: string; className: string }> = {
  PENDING_AUTHORIZATION: { label: 'Pending QR Auth', className: 'text-slate-600' },
  AUTHORIZED: { label: 'Authorized', className: 'text-blue-800' },
  IN_PROGRESS: { label: 'In Progress', className: 'text-emerald-700' },
  SUSPENDED: { label: 'Suspended', className: 'text-red-700 font-semibold' },
  RESUME_PENDING: { label: 'Resume Pending', className: 'text-amber-800 font-semibold' },
  TERMINATED: { label: 'Terminated (lockdown)', className: 'text-red-700 font-semibold' },
  SUBMITTED: { label: 'Submitted', className: 'text-slate-700' },
  AUTO_SUBMITTED: { label: 'Auto-Submitted', className: 'text-slate-700' },
  EXPIRED: { label: 'Expired', className: 'text-slate-500' },
  CANCELLED: { label: 'Cancelled', className: 'text-slate-400' },
};

const INCIDENT_TYPE_LABELS: Record<IncidentEventType, string> = {
  FULLSCREEN_EXIT: 'Fullscreen Exited',
  PAGE_HIDDEN: 'Tab / Page Hidden',
  WINDOW_BLUR: 'Window Unfocused',
  CONNECTION_INTERRUPTION: 'Connection Interrupted',
  HEARTBEAT_MISSED: 'Heartbeat Missed (>45s)',
  UNUSUAL_SESSION_RECONNECT: 'Unusual Reconnect',
  MANUAL_TEACHER_FLAG: 'Manual Teacher Flag',
};

const SEVERITY_META: Record<IncidentSeverity, { label: string; className: string }> = {
  high: { label: 'High', className: 'text-red-700 font-semibold' },
  medium: { label: 'Medium', className: 'text-amber-800 font-semibold' },
  low: { label: 'Info / Low', className: 'text-slate-600 font-medium' },
};

function formatHeartbeatAge(session: TeacherMonitorSessionItem): string {
  if (session.status !== 'IN_PROGRESS') {
    return '—';
  }
  if (session.heartbeatAgeSeconds === null) {
    return 'No ping yet';
  }
  if (session.heartbeatAgeSeconds < 5) {
    return 'Just now';
  }
  if (session.heartbeatAgeSeconds < 60) {
    return `${session.heartbeatAgeSeconds}s ago`;
  }
  const mins = Math.floor(session.heartbeatAgeSeconds / 60);
  const secs = session.heartbeatAgeSeconds % 60;
  return `${mins}m ${secs}s ago`;
}

function formatIncidentDetails(incident: TeacherIncidentRecord): string | null {
  const trigger =
    typeof incident.metadata.trigger === 'string' ? incident.metadata.trigger : null;
  const durationMs =
    typeof incident.metadata.durationMs === 'number' ? incident.metadata.durationMs : null;
  const hbAge =
    typeof incident.metadata.heartbeatAgeSeconds === 'number'
      ? incident.metadata.heartbeatAgeSeconds
      : null;

  if (durationMs !== null) {
    const secs = Math.max(1, Math.round(durationMs / 1000));
    return `Offline duration ~${secs}s (non-punitive reliability log)`;
  }
  if (hbAge !== null) {
    return `Last ping was ${hbAge}s ago (informational alert)`;
  }
  if (trigger === 'visibilitychange') {
    return 'Browser tab became hidden or switched away';
  }
  if (trigger === 'fullscreenchange') {
    return 'Candidate exited fullscreen view during attempt';
  }
  if (trigger === 'window_blur_debounced_2500ms') {
    return 'Examination window remained unfocused for over 2.5 seconds';
  }
  return null;
}

export function MonitoringView({
  initialExamId,
  onNavigate,
}: {
  initialExamId?: string;
  onNavigate?: (path: string) => void;
}) {
  const { apiFetch } = useAuth();

  const [exams, setExams] = useState<TeacherAssignedExamRecord[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>(initialExamId || '');
  const [loadingExams, setLoadingExams] = useState(true);
  const [snapshot, setSnapshot] = useState<TeacherExamMonitorSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<SessionFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedStudentId, setFocusedStudentId] = useState<string | null>(null);
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);
  const [ackNotes, setAckNotes] = useState<Record<string, string>>({});
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  const loadExams = useCallback(async () => {
    setLoadingExams(true);
    try {
      const res = await apiFetch<{ items: TeacherAssignedExamRecord[] }>('/api/teacher/exams');
      setExams(res.items);
      setSelectedExamId((prev) => {
        if (prev && res.items.some((e) => e.id === prev)) return prev;
        const firstActive = res.items.find((e) => e.status === 'active');
        return firstActive?.id ?? res.items[0]?.id ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load assigned examinations.');
    } finally {
      setLoadingExams(false);
    }
  }, [apiFetch]);

  const loadMonitorSnapshot = useCallback(
    async (examId: string, silent: boolean = false) => {
      if (!examId) {
        setSnapshot(null);
        return;
      }
      if (!silent) {
        setLoadingSnapshot(true);
      }
      try {
        const res = await apiFetch<{ item: TeacherExamMonitorSnapshot }>(
          `/api/teacher/exams/${examId}/monitor`
        );
        setSnapshot(res.item);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load live monitor snapshot.');
      } finally {
        if (!silent) {
          setLoadingSnapshot(false);
        }
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  useEffect(() => {
    setFocusedStudentId(null);
    if (selectedExamId) {
      void loadMonitorSnapshot(selectedExamId, false);
    } else {
      setSnapshot(null);
    }
  }, [loadMonitorSnapshot, selectedExamId]);

  useEffect(() => {
    if (!selectedExamId) return;
    const interval = window.setInterval(() => {
      void loadMonitorSnapshot(selectedExamId, true);
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [loadMonitorSnapshot, selectedExamId]);

  useExamSocket(
    useCallback(
      (event: WsServerEvent) => {
        if (!selectedExamId) return;
        if (
          (event.type === 'incident:recorded' ||
            event.type === 'monitor:heartbeat' ||
            event.type === 'checkin:updated') &&
          event.examId === selectedExamId
        ) {
          void loadMonitorSnapshot(selectedExamId, true);
        }
      },
      [loadMonitorSnapshot, selectedExamId]
    )
  );

  const handleAcknowledgeIncident = async (incidentId: string) => {
    setAcknowledgingId(incidentId);
    setActionFeedback(null);
    setError(null);
    try {
      const note = ackNotes[incidentId]?.trim() || 'Reviewed by invigilator';
      const res = await apiFetch<{ item: TeacherIncidentRecord }>(
        `/api/teacher/incidents/${incidentId}/acknowledge`,
        {
          method: 'POST',
          body: JSON.stringify({ note }),
        }
      );
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              incidents: prev.incidents.map((inc) =>
                inc.id === incidentId ? res.item : inc
              ),
            }
          : prev
      );
      setActionFeedback('Incident marked as acknowledged.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to acknowledge incident.');
    } finally {
      setAcknowledgingId(null);
    }
  };

  const filteredSessions = useMemo(() => {
    if (!snapshot) return [];
    const query = searchQuery.trim().toLowerCase();
    return snapshot.sessions.filter((s) => {
      if (activeTab === 'in_progress' && s.status !== 'IN_PROGRESS') return false;
      if (activeTab === 'stale' && !s.isHeartbeatStale) return false;
      if (
        activeTab === 'suspended' &&
        s.status !== 'SUSPENDED' &&
        s.status !== 'RESUME_PENDING' &&
        s.status !== 'TERMINATED'
      ) {
        return false;
      }
      if (
        activeTab === 'checkin' &&
        s.status !== 'PENDING_AUTHORIZATION' &&
        s.status !== 'AUTHORIZED'
      ) {
        return false;
      }
      if (
        activeTab === 'submitted' &&
        s.status !== 'SUBMITTED' &&
        s.status !== 'AUTO_SUBMITTED' &&
        s.status !== 'EXPIRED'
      ) {
        return false;
      }
      if (!query) return true;
      return (
        s.studentName.toLowerCase().includes(query) ||
        s.studentNumber.toLowerCase().includes(query) ||
        (s.batchName ?? '').toLowerCase().includes(query)
      );
    });
  }, [activeTab, searchQuery, snapshot]);

  const filteredIncidents = useMemo(() => {
    if (!snapshot) return [];
    const query = searchQuery.trim().toLowerCase();
    return snapshot.incidents.filter((inc) => {
      if (focusedStudentId && inc.studentId !== focusedStudentId) return false;
      if (!query) return true;
      return (
        inc.studentName.toLowerCase().includes(query) ||
        inc.studentNumber.toLowerCase().includes(query) ||
        INCIDENT_TYPE_LABELS[inc.eventType].toLowerCase().includes(query)
      );
    });
  }, [focusedStudentId, searchQuery, snapshot]);

  const focusedStudent = useMemo(
    () => snapshot?.sessions.find((s) => s.studentId === focusedStudentId) ?? null,
    [focusedStudentId, snapshot]
  );

  const summary = snapshot?.summary;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Live Session Monitor &amp; Incidents
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Track active student heartbeats, browser monitoring warnings, automatic suspensions, and incident acknowledgements in real time.
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          {onNavigate && selectedExamId && (
            <button
              type="button"
              onClick={() => onNavigate(`/teacher/scanner?examId=${selectedExamId}`)}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Scan QR Check-In</span>
            </button>
          )}
          <button
            type="button"
            disabled={!selectedExamId || loadingSnapshot}
            onClick={() => {
              if (selectedExamId) void loadMonitorSnapshot(selectedExamId, false);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingSnapshot ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh Feed</span>
          </button>
        </div>
      </div>

      {/* Exam Selector & Search Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex-1 min-w-[220px]">
          <label htmlFor="monitor-exam-select" className="block text-xs font-semibold text-slate-700">
            Monitored Examination
          </label>
          <select
            id="monitor-exam-select"
            value={selectedExamId}
            disabled={loadingExams || exams.length === 0}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
          >
            {exams.length === 0 ? (
              <option value="">No assigned examinations</option>
            ) : (
              exams.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.title} ({exam.subjectCode ?? exam.subjectName} · {exam.status.toUpperCase()})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex-1 min-w-[220px]">
          <label htmlFor="monitor-search" className="block text-xs font-semibold text-slate-700">
            Filter Candidate or Incident
          </label>
          <div className="mt-1 relative">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="monitor-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search student name, ID, batch, or event..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            />
          </div>
        </div>

        {snapshot && (
          <div className="text-xs text-slate-600 lg:text-right shrink-0 space-y-0.5">
            <p className="font-semibold text-slate-800">
              Policy: Warn at{' '}
              <span className="font-mono tabular-nums">
                {snapshot.exam.violationPolicy.warningThreshold}
              </span>{' '}
              · Suspend at{' '}
              <span className="font-mono tabular-nums">
                {snapshot.exam.violationPolicy.suspendThreshold}
              </span>
            </p>
            <p className="text-slate-500">
              {snapshot.exam.violationPolicy.requireFullscreen
                ? 'Fullscreen requested on start'
                : 'Standard window mode'}
            </p>
          </div>
        )}
      </section>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {actionFeedback && (
        <div role="status" className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900">
          {actionFeedback}
        </div>
      )}

      {loadingExams && !snapshot ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-4" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : exams.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
          No examinations are currently assigned to your invigilator account. Once an administrator assigns an examination to you, live monitoring and incident review will appear here.
        </section>
      ) : (
        snapshot &&
        summary && (
          <>
            {/* 6-Metric KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">In Progress</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-emerald-700 tabular-nums">
                  {summary.inProgress}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">Closed</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-red-700 tabular-nums">
                  {summary.terminated + summary.suspended}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">Stale Heartbeat</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-amber-700 tabular-nums">
                  {summary.staleHeartbeats}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">Check-In / Auth</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-blue-900 tabular-nums">
                  {summary.pendingAuthorization + summary.authorized}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">Submitted</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {summary.submitted}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">Recorded Incidents</p>
                <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {summary.totalIncidents}
                </p>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
              {(
                [
                  { id: 'all', label: `All Sessions (${summary.totalSessions})` },
                  { id: 'in_progress', label: `In Progress (${summary.inProgress})` },
                  { id: 'stale', label: `Stale (${summary.staleHeartbeats})` },
                  { id: 'suspended', label: `Closed (${summary.terminated + summary.suspended})` },
                  {
                    id: 'checkin',
                    label: `Check-In / Auth (${summary.pendingAuthorization + summary.authorized})`,
                  },
                  { id: 'submitted', label: `Submitted (${summary.submitted})` },
                ] as Array<{ id: SessionFilterTab; label: string }>
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-blue-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Two-Zone Monitoring Split */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Candidate Sessions Table */}
              <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Candidate Sessions
                    </h2>
                    <p className="text-xs text-slate-500">
                      Select a candidate row to isolate their incident timeline
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-600 tabular-nums">
                    {filteredSessions.length} shown
                  </span>
                </div>

                {filteredSessions.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    No candidate sessions match your current filter.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 bg-slate-50/70">
                          <th className="py-2.5 px-4 font-semibold">Candidate</th>
                          <th className="py-2.5 px-3 font-semibold">State</th>
                          <th className="py-2.5 px-3 font-semibold">Heartbeat</th>
                          <th className="py-2.5 px-3 font-semibold">Progress</th>
                          <th className="py-2.5 px-3 font-semibold">Alerts</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Timeline</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredSessions.map((session) => {
                          const st = SESSION_STATUS_META[session.status];
                          const isSelected = focusedStudentId === session.studentId;
                          const suspendThreshold = snapshot.exam.violationPolicy.suspendThreshold;
                          const warningThreshold = snapshot.exam.violationPolicy.warningThreshold;

                          return (
                            <tr
                              key={session.sessionId}
                              className={isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50/70'}
                            >
                              <td className="py-3 px-4">
                                <p className="font-semibold text-slate-900">{session.studentName}</p>
                                <p className="font-mono text-[11px] text-slate-500">
                                  {session.studentNumber}
                                  {session.batchName ? ` · ${session.batchName}` : ''}
                                </p>
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <span className={`inline-flex items-center gap-1 ${st.className}`}>
                                  {session.status === 'SUSPENDED' && (
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  {session.status === 'TERMINATED' && (
                                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  {session.status === 'IN_PROGRESS' && (
                                    <Activity className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  <span>{st.label}</span>
                                </span>
                              </td>
                              <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                                {session.isHeartbeatStale ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                                    <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>Stale ({formatHeartbeatAge(session)})</span>
                                  </span>
                                ) : (
                                  <span className="text-slate-600">{formatHeartbeatAge(session)}</span>
                                )}
                              </td>
                              <td className="py-3 px-3 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                                {session.totalQuestions > 0
                                  ? `${session.answeredCount}/${session.totalQuestions}`
                                  : '—'}
                              </td>
                              <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                                <span
                                  className={
                                    session.penaltyIncidentCount >= suspendThreshold
                                      ? 'font-bold text-red-700'
                                      : session.penaltyIncidentCount >= warningThreshold
                                        ? 'font-semibold text-amber-800'
                                        : 'text-slate-700'
                                  }
                                >
                                  {session.penaltyIncidentCount}/{suspendThreshold}
                                </span>
                                {session.incidentCount > session.penaltyIncidentCount && (
                                  <span className="text-slate-400">
                                    {' '}
                                    (+{session.incidentCount - session.penaltyIncidentCount} info)
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFocusedStudentId((prev) =>
                                      prev === session.studentId ? null : session.studentId
                                    )
                                  }
                                  className={`px-2.5 py-1 rounded text-xs font-semibold cursor-pointer ${
                                    isSelected
                                      ? 'bg-blue-900 text-white'
                                      : 'text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100'
                                  }`}
                                >
                                  {isSelected ? 'Showing' : 'Filter logs'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Incident Timeline Panel */}
              <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-slate-700" aria-hidden="true" />
                      <span>Incident Log Timeline</span>
                    </h2>
                    <p className="text-xs text-slate-500">
                      {focusedStudent
                        ? `Filtered to ${focusedStudent.studentName} (${focusedStudent.studentNumber})`
                        : 'Chronological browser & connectivity events'}
                    </p>
                  </div>
                  {focusedStudent && (
                    <button
                      type="button"
                      onClick={() => setFocusedStudentId(null)}
                      className="text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                    >
                      Show all candidates
                    </button>
                  )}
                </div>

                {filteredIncidents.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    No monitoring incidents recorded for this selection yet.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-200 max-h-[680px] overflow-y-auto">
                    {filteredIncidents.map((incident) => {
                      const sev = SEVERITY_META[incident.severity];
                      const detailLine = formatIncidentDetails(incident);
                      const isPending = incident.reviewStatus === 'pending';

                      return (
                        <li key={incident.id} className="p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className={sev.className}>
                              {sev.label} · {INCIDENT_TYPE_LABELS[incident.eventType]}
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono text-slate-500 tabular-nums">
                              <Clock className="w-3 h-3" aria-hidden="true" />
                              {new Date(incident.serverRecordedAt).toLocaleTimeString()}
                            </span>
                          </div>

                          <div className="text-xs text-slate-700">
                            <span className="font-semibold text-slate-900">
                              {incident.studentName}
                            </span>{' '}
                            <span className="font-mono text-slate-500">
                              ({incident.studentNumber})
                            </span>
                          </div>

                          {detailLine && (
                            <p className="text-xs text-slate-600">{detailLine}</p>
                          )}

                          {isPending ? (
                            <div className="pt-1 flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                aria-label={`Review note for ${incident.studentName}`}
                                placeholder="Optional review note..."
                                value={ackNotes[incident.id] ?? ''}
                                onChange={(e) =>
                                  setAckNotes((prev) => ({
                                    ...prev,
                                    [incident.id]: e.target.value,
                                  }))
                                }
                                className="flex-1 min-w-[140px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                              />
                              <button
                                type="button"
                                disabled={acknowledgingId === incident.id}
                                onClick={() => void handleAcknowledgeIncident(incident.id)}
                                className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                              >
                                {acknowledgingId === incident.id ? 'Saving...' : 'Acknowledge'}
                              </button>
                            </div>
                          ) : (
                            <div className="pt-1 flex items-center gap-1.5 text-xs text-emerald-800">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                {incident.reviewStatus === 'acknowledged'
                                  ? 'Acknowledged'
                                  : incident.reviewStatus === 'approved_resume'
                                    ? 'Approved for resume'
                                    : 'Rejected'}
                                {incident.reviewedByName ? ` by ${incident.reviewedByName}` : ''}
                                {incident.reviewNote ? ` — "${incident.reviewNote}"` : ''}
                              </span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          </>
        )
      )}
    </div>
  );
}
