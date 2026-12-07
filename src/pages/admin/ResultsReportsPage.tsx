import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, Lock, Search, Unlock } from 'lucide-react';
import { DescriptiveGradingPanel } from '../../components/DescriptiveGradingPanel';
import { useAuth } from '../../context/AuthContext';
import type {
  AdminResultsSnapshot,
  ExamRecord,
  ExamReleaseResult,
  ExamResultStatus,
} from '../../shared/types';

type AdminResultsTab = 'results' | 'grading' | 'exports';

function toLocalInputValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ResultMetricCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">{value}</p>
    </div>
  );
}

const RESULT_STATUS_STYLE: Record<ExamResultStatus, { label: string; className: string }> = {
  pending_review: { label: 'Pending Review', className: 'text-amber-800 font-semibold' },
  graded: { label: 'Graded', className: 'text-blue-800 font-semibold' },
  passed: { label: 'Passed', className: 'text-emerald-700 font-semibold' },
  failed: { label: 'Failed', className: 'text-red-700 font-semibold' },
};

export function ResultsReportsPage() {
  const { apiFetch, token } = useAuth();

  const [activeTab, setActiveTab] = useState<AdminResultsTab>('results');
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [snapshot, setSnapshot] = useState<AdminResultsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  // Filters
  const [examFilter, setExamFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<ExamResultStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Release Controls State (selected exam in release panel)
  const [releaseExamId, setReleaseExamId] = useState('');
  const [releaseShowExplanations, setReleaseShowExplanations] = useState(false);
  const [releaseScheduledAt, setReleaseScheduledAt] = useState('');
  const [savingRelease, setSavingRelease] = useState(false);

  // CSV Exports State
  const [exportAuditAction, setExportAuditAction] = useState('');
  const [exportAuditSearch, setExportAuditSearch] = useState('');
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const loadExamsAndResults = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (examFilter !== 'all') qs.set('examId', examFilter);
      if (statusFilter !== 'all') qs.set('resultStatus', statusFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const [examsRes, resultsRes] = await Promise.all([
        apiFetch<{ items: ExamRecord[] }>('/api/admin/exams'),
        apiFetch<{ item: AdminResultsSnapshot }>(`/api/admin/results?${qs.toString()}`),
      ]);
      setExams(examsRes.items);
      setSnapshot(resultsRes.item);

      setReleaseExamId((prev) => {
        const chosen =
          (prev && examsRes.items.find((e) => e.id === prev)) ||
          (examFilter !== 'all' ? examsRes.items.find((e) => e.id === examFilter) : undefined) ||
          examsRes.items[0];
        if (!chosen) return '';
        setReleaseShowExplanations(chosen.showExplanations);
        setReleaseScheduledAt(toLocalInputValue(chosen.resultReleaseAt));
        return chosen.id;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load examination results.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, examFilter, searchQuery, statusFilter]);

  useEffect(() => {
    void loadExamsAndResults();
  }, [loadExamsAndResults]);

  const selectedReleaseExam = exams.find((e) => e.id === releaseExamId) ?? null;

  const handleSelectReleaseExam = (id: string) => {
    setReleaseExamId(id);
    const exam = exams.find((e) => e.id === id);
    if (exam) {
      setReleaseShowExplanations(exam.showExplanations);
      setReleaseScheduledAt(toLocalInputValue(exam.resultReleaseAt));
    }
  };

  const handleReleaseUpdate = async (released: boolean) => {
    if (!selectedReleaseExam) return;
    setError(null);
    setActionBanner(null);
    setSavingRelease(true);
    try {
      const scheduledIso = releaseScheduledAt.trim()
        ? new Date(releaseScheduledAt).toISOString()
        : null;
      const res = await apiFetch<{ item: ExamReleaseResult }>(
        `/api/admin/exams/${selectedReleaseExam.id}/results-release`,
        {
          method: 'POST',
          body: JSON.stringify({
            released,
            showExplanations: releaseShowExplanations,
            resultReleaseAt: scheduledIso,
          }),
        }
      );
      setActionBanner(
        res.item.resultsReleased
          ? `Results released for "${selectedReleaseExam.title}" (${res.item.releasedCount} result record${res.item.releasedCount === 1 ? '' : 's'}). Explanations: ${res.item.showExplanations ? 'Enabled' : 'Hidden'}.`
          : `Results withheld for "${selectedReleaseExam.title}". Students cannot view scores until released.`
      );
      await loadExamsAndResults();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update result release settings.');
    } finally {
      setSavingRelease(false);
    }
  };

  const handleDownloadCsv = async (key: string, endpoint: string, filename: string) => {
    setError(null);
    setActionBanner(null);
    setDownloadingKey(key);
    try {
      const headers = new Headers();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(endpoint, { headers });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Export failed (${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setActionBanner(`Exported ${filename} cleanly with formula sanitization.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download CSV report.');
    } finally {
      setDownloadingKey(null);
    }
  };

  const buildResultsCsvUrl = () => {
    const qs = new URLSearchParams();
    if (examFilter !== 'all') qs.set('examId', examFilter);
    if (statusFilter !== 'all') qs.set('resultStatus', statusFilter);
    if (searchQuery.trim()) qs.set('search', searchQuery.trim());
    const q = qs.toString();
    return q ? `/api/admin/reports/results.csv?${q}` : '/api/admin/reports/results.csv';
  };

  const buildIncidentsCsvUrl = () => {
    const qs = new URLSearchParams();
    if (examFilter !== 'all') qs.set('examId', examFilter);
    const q = qs.toString();
    return q ? `/api/admin/reports/incidents.csv?${q}` : '/api/admin/reports/incidents.csv';
  };

  const buildAuditLogsCsvUrl = () => {
    const qs = new URLSearchParams();
    if (exportAuditAction.trim()) qs.set('action', exportAuditAction.trim());
    if (exportAuditSearch.trim()) qs.set('search', exportAuditSearch.trim());
    const q = qs.toString();
    return q ? `/api/admin/reports/audit-logs.csv?${q}` : '/api/admin/reports/audit-logs.csv';
  };

  const summary = snapshot?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Results &amp; Reports</h1>
          <p className="mt-1 text-sm text-slate-600">
            Review candidate scores, grade descriptive answers, manage result release, and export audit-safe CSV reports.
          </p>
        </div>
        <button
          type="button"
          disabled={downloadingKey === 'quick-results'}
          onClick={() =>
            void handleDownloadCsv('quick-results', buildResultsCsvUrl(), 'examlock-results.csv')
          }
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>{downloadingKey === 'quick-results' ? 'Exporting...' : 'Export Results CSV'}</span>
        </button>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <ResultMetricCard label="Total Results" value={summary?.totalResults ?? 0} />
        <ResultMetricCard label="Pending Review" value={summary?.pendingReviewCount ?? 0} />
        <ResultMetricCard label="Passed" value={summary?.passedCount ?? 0} />
        <ResultMetricCard label="Failed" value={summary?.failedCount ?? 0} />
        <ResultMetricCard label="Avg Total Marks" value={summary?.averageTotalMarks ?? 0} />
        <ResultMetricCard label="Released" value={summary?.releasedResultsCount ?? 0} />
      </div>

      {/* Workspace Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'results', label: 'Results & Release Controls' },
            { id: 'grading', label: 'Descriptive Grading Queue' },
            { id: 'exports', label: 'Incidents & Audit CSV Exports' },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-blue-900 text-white'
                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {actionBanner && (
        <div
          role="status"
          className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{actionBanner}</span>
        </div>
      )}

      {activeTab === 'results' && (
        <div className="space-y-6">
          {/* Exam Release & Explanations Controls */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Exam Result Release &amp; Explanation Controls
                </h2>
                <p className="text-xs text-slate-500">
                  Students cannot view marks or pass/fail status until an examination is released or its scheduled release timestamp arrives.
                </p>
              </div>
              {selectedReleaseExam && (
                <span
                  className={`text-xs font-semibold whitespace-nowrap ${
                    selectedReleaseExam.resultsReleased
                      ? 'text-emerald-700'
                      : selectedReleaseExam.resultReleaseAt
                        ? 'text-blue-800'
                        : 'text-slate-600'
                  }`}
                >
                  {selectedReleaseExam.resultsReleased
                    ? 'Currently Released'
                    : selectedReleaseExam.resultReleaseAt
                      ? `Scheduled: ${new Date(selectedReleaseExam.resultReleaseAt).toLocaleString()}`
                      : 'Currently Withheld'}
                </span>
              )}
            </div>

            {exams.length === 0 ? (
              <p className="text-xs text-slate-500">No examinations configured yet.</p>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
                <div className="lg:col-span-4">
                  <label htmlFor="release-exam-select" className="block text-xs font-semibold text-slate-700">
                    Examination
                  </label>
                  <select
                    id="release-exam-select"
                    value={releaseExamId}
                    onChange={(e) => handleSelectReleaseExam(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    {exams.map((exam) => (
                      <option key={exam.id} value={exam.id}>
                        {exam.subjectCode ? `${exam.subjectCode} · ${exam.title}` : exam.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-3">
                  <label htmlFor="release-schedule-input" className="block text-xs font-semibold text-slate-700">
                    Scheduled Release Time (optional)
                  </label>
                  <input
                    id="release-schedule-input"
                    type="datetime-local"
                    value={releaseScheduledAt}
                    onChange={(e) => setReleaseScheduledAt(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                  />
                </div>

                <div className="lg:col-span-2 pb-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={releaseShowExplanations}
                      onChange={(e) => setReleaseShowExplanations(e.target.checked)}
                    />
                    <span>Show explanations</span>
                  </label>
                </div>

                <div className="lg:col-span-3 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={savingRelease || !selectedReleaseExam}
                    onClick={() => void handleReleaseUpdate(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{selectedReleaseExam?.resultsReleased ? 'Save & Keep Released' : 'Release Results'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingRelease || !selectedReleaseExam}
                    onClick={() => void handleReleaseUpdate(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Withhold</span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Filters */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative sm:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search student results"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search student name, student ID, batch, or exam..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
              />
            </div>

            <select
              aria-label="Filter results by examination"
              value={examFilter}
              onChange={(e) => setExamFilter(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            >
              <option value="all">All examinations</option>
              {exams.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.subjectCode ? `${exam.subjectCode} · ${exam.title}` : exam.title}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by result status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ExamResultStatus | 'all')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            >
              <option value="all">All result statuses</option>
              <option value="pending_review">Pending Review</option>
              <option value="passed">Passed</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          {/* Results Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {loading && !snapshot ? (
              <div className="p-6 space-y-3" aria-busy="true">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="h-12 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : !snapshot || snapshot.items.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No examination result records match your current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Candidate</th>
                      <th className="py-3 px-4">Examination</th>
                      <th className="py-3 px-4 text-right">Objective</th>
                      <th className="py-3 px-4 text-right">Descriptive</th>
                      <th className="py-3 px-4 text-right">Total</th>
                      <th className="py-3 px-4">Result Status</th>
                      <th className="py-3 px-4 text-right">Incidents</th>
                      <th className="py-3 px-4">Release</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {snapshot.items.map((row) => {
                      const st = RESULT_STATUS_STYLE[row.resultStatus];
                      return (
                        <tr key={row.resultId} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900">{row.studentName}</p>
                            <p className="font-mono text-xs text-slate-500 tabular-nums">
                              {row.studentNumber}
                              {row.batchName ? ` · ${row.batchName}` : ''}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900">{row.examTitle}</p>
                            <p className="text-xs text-slate-500">
                              {row.subjectCode ?? 'EXAM'} · {row.sessionStatus}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                            {row.objectiveMarks}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                            {row.descriptiveMarks === null ? '—' : row.descriptiveMarks}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            {row.totalMarks} / {row.maxMarks}
                            <span className="block text-[11px] font-normal text-slate-500">
                              Pass {row.passingMarks}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">
                            <span className={st.className}>{st.label}</span>
                            {row.pendingDescriptiveCount > 0 && (
                              <span className="block text-[11px] text-slate-500 tabular-nums">
                                {row.pendingDescriptiveCount} ungraded
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                            {row.incidentCount}
                            {row.penaltyIncidentCount > 0 && (
                              <span className="block text-[11px] text-amber-800">
                                {row.penaltyIncidentCount} integrity
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">
                            <span
                              className={
                                row.effectivelyReleased
                                  ? 'font-semibold text-emerald-700'
                                  : 'text-slate-500'
                              }
                            >
                              {row.effectivelyReleased ? 'Released' : 'Withheld'}
                            </span>
                            <span className="block text-[11px] text-slate-500">
                              {row.showExplanations ? 'Explanations on' : 'Explanations off'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'grading' && (
        <DescriptiveGradingPanel
          apiBase="/api/admin"
          exams={exams.map((e) => ({
            id: e.id,
            title: e.title,
            subjectCode: e.subjectCode,
          }))}
          selectedExamId={examFilter}
          onExamChange={setExamFilter}
          onGraded={() => {
            void loadExamsAndResults();
          }}
        />
      )}

      {activeTab === 'exports' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Candidate Results Report
              </h2>
              <p className="text-xs text-slate-600">
                Exports objective marks, descriptive marks, totals, pass/fail status, release state, and incident counts. Respects current exam and status filters.
              </p>
            </div>
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div>
                <label htmlFor="exp-results-exam" className="block text-xs font-semibold text-slate-700">
                  Scope Exam
                </label>
                <select
                  id="exp-results-exam"
                  value={examFilter}
                  onChange={(e) => setExamFilter(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="all">All examinations</option>
                  {exams.map((exam) => (
                    <option key={exam.id} value={exam.id}>
                      {exam.title}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={downloadingKey === 'csv-results'}
                onClick={() =>
                  void handleDownloadCsv('csv-results', buildResultsCsvUrl(), 'examlock-results.csv')
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{downloadingKey === 'csv-results' ? 'Generating...' : 'Download Results CSV'}</span>
              </button>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Proctoring Incidents Report
              </h2>
              <p className="text-xs text-slate-600">
                Exports recorded browser integrity and reliability events, severity levels, invigilator acknowledgement timestamps, and review notes.
              </p>
            </div>
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div>
                <label htmlFor="exp-inc-exam" className="block text-xs font-semibold text-slate-700">
                  Scope Exam
                </label>
                <select
                  id="exp-inc-exam"
                  value={examFilter}
                  onChange={(e) => setExamFilter(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="all">All examinations</option>
                  {exams.map((exam) => (
                    <option key={exam.id} value={exam.id}>
                      {exam.title}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={downloadingKey === 'csv-incidents'}
                onClick={() =>
                  void handleDownloadCsv(
                    'csv-incidents',
                    buildIncidentsCsvUrl(),
                    'examlock-incidents.csv'
                  )
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>
                  {downloadingKey === 'csv-incidents' ? 'Generating...' : 'Download Incidents CSV'}
                </span>
              </button>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Security &amp; Audit Log Export
              </h2>
              <p className="text-xs text-slate-600">
                Exports up to 500 recent administrative, grading, release, and proctoring audit events with spreadsheet formula injection neutralized.
              </p>
            </div>
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label htmlFor="exp-audit-action" className="block text-xs font-semibold text-slate-700">
                    Action Filter
                  </label>
                  <input
                    id="exp-audit-action"
                    type="text"
                    value={exportAuditAction}
                    onChange={(e) => setExportAuditAction(e.target.value)}
                    placeholder="e.g. ADMIN_RESULTS_RELEASE"
                    className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="exp-audit-search" className="block text-xs font-semibold text-slate-700">
                    Search Text
                  </label>
                  <input
                    id="exp-audit-search"
                    type="text"
                    value={exportAuditSearch}
                    onChange={(e) => setExportAuditSearch(e.target.value)}
                    placeholder="Actor or entity ID..."
                    className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={downloadingKey === 'csv-audit'}
                onClick={() =>
                  void handleDownloadCsv(
                    'csv-audit',
                    buildAuditLogsCsvUrl(),
                    'examlock-audit-logs.csv'
                  )
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>
                  {downloadingKey === 'csv-audit' ? 'Generating...' : 'Download Audit Logs CSV'}
                </span>
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
