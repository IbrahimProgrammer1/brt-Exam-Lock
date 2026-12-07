import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock, Lock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type {
  ExamResultStatus,
  StudentReleasedResultDetail,
  StudentResultSummaryItem,
} from '../../shared/types';

const STATUS_DISPLAY: Record<ExamResultStatus | 'unreleased', { label: string; className: string }> = {
  unreleased: { label: 'Results Pending Release', className: 'text-slate-600 font-medium' },
  pending_review: { label: 'Pending Descriptive Grading', className: 'text-amber-800 font-semibold' },
  graded: { label: 'Graded', className: 'text-blue-800 font-semibold' },
  passed: { label: 'Passed', className: 'text-emerald-700 font-semibold' },
  failed: { label: 'Not Passed', className: 'text-red-700 font-semibold' },
};

export function StudentResultsView() {
  const { apiFetch } = useAuth();
  const [items, setItems] = useState<StudentResultSummaryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StudentReleasedResultDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadResults = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items: StudentResultSummaryItem[] }>('/api/student/results');
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load examination results.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadResults();
  }, [loadResults]);

  const openDetail = async (sessionId: string) => {
    setSelectedSessionId(sessionId);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const res = await apiFetch<{ item: StudentReleasedResultDetail }>(
        `/api/student/results/${sessionId}`
      );
      setDetail(res.item);
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : 'Unable to load score breakdown.'
      );
    } finally {
      setDetailLoading(false);
    }
  };

  if (selectedSessionId) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedSessionId(null);
              setDetail(null);
              setDetailError(null);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to all results</span>
          </button>
        </div>

        {detailLoading && (
          <div className="space-y-4" aria-busy="true">
            <div className="h-32 bg-white border border-slate-200 rounded-xl animate-pulse" />
            <div className="h-48 bg-white border border-slate-200 rounded-xl animate-pulse" />
          </div>
        )}

        {detailError && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
            {detailError}
          </div>
        )}

        {detail && (
          <div className="space-y-6">
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className={STATUS_DISPLAY[detail.resultStatus].className}>
                      {STATUS_DISPLAY[detail.resultStatus].label}
                    </span>
                    <span className="font-mono text-slate-700">
                      · {detail.subjectCode ?? 'EXAM'}
                    </span>
                    <span className="text-slate-600">· {detail.subjectName}</span>
                  </div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    {detail.examTitle}
                  </h1>
                  {detail.submittedAt && (
                    <p className="text-xs font-mono text-slate-500 tabular-nums">
                      Submitted {new Date(detail.submittedAt).toLocaleString()}
                      {detail.releasedAt
                        ? ` · Released ${new Date(detail.releasedAt).toLocaleString()}`
                        : ''}
                    </p>
                  )}
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-xs font-medium text-slate-500">Total Score</p>
                  <p className="font-display text-3xl font-bold text-slate-900 tabular-nums">
                    {detail.totalMarks}{' '}
                    <span className="text-base font-normal text-slate-500">
                      / {detail.maxMarks}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500 tabular-nums">
                    Passing mark: {detail.passingMarks}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-xs text-slate-500">Objective Score</p>
                  <p className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                    {detail.objectiveMarks}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-xs text-slate-500">Descriptive Score</p>
                  <p className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                    {detail.descriptiveMarks === null ? 'Pending' : detail.descriptiveMarks}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-xs text-slate-500">Explanations Policy</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    {detail.showExplanations
                      ? 'Explanations & model answers shown'
                      : 'Hidden by examination policy'}
                  </p>
                </div>
              </div>
            </section>

            <section className="space-y-4">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Question Breakdown ({detail.questions.length})
              </h2>

              {detail.questions.map((q) => (
                <article
                  key={q.questionId}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-slate-200">
                    <div className="text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-800">
                        Q{q.displayOrder}
                      </span>{' '}
                      · {q.topic} ·{' '}
                      {q.questionType === 'mcq_single'
                        ? 'Single Choice'
                        : q.questionType === 'mcq_multi'
                          ? 'Multiple Choice'
                          : q.questionType === 'short_text'
                            ? 'Short Answer'
                            : 'Long Essay'}
                    </div>
                    <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {q.awardedMarks === null
                        ? `Pending / ${q.maxMarks} marks`
                        : `${q.awardedMarks} / ${q.maxMarks} marks`}
                    </span>
                  </div>

                  <p className="text-sm font-medium text-slate-900 whitespace-pre-wrap">
                    {q.prompt}
                  </p>

                  {q.codeBlock && (
                    <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto">
                      <code>{q.codeBlock}</code>
                    </pre>
                  )}

                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1">
                    <p className="text-xs font-semibold text-slate-600">Your Response</p>
                    <p className="text-sm text-slate-900 whitespace-pre-wrap">
                      {q.studentAnswerText}
                    </p>
                  </div>

                  {q.graderFeedback && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3.5 space-y-1">
                      <p className="text-xs font-semibold text-blue-900">Grader Comment</p>
                      <p className="text-sm text-blue-950 whitespace-pre-wrap">
                        {q.graderFeedback}
                      </p>
                    </div>
                  )}

                  {detail.showExplanations ? (
                    (q.correctAnswerSummary || q.explanation) && (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 space-y-1.5">
                        {q.correctAnswerSummary && (
                          <p className="text-xs text-emerald-950">
                            <span className="font-semibold">Correct / Model Answer:</span>{' '}
                            {q.correctAnswerSummary}
                          </p>
                        )}
                        {q.explanation && (
                          <p className="text-xs text-emerald-900 whitespace-pre-wrap">
                            <span className="font-semibold">Explanation:</span> {q.explanation}
                          </p>
                        )}
                      </div>
                    )
                  ) : (
                    <p className="text-xs text-slate-400">
                      Answer explanations are hidden for this examination.
                    </p>
                  )}
                </article>
              ))}
            </section>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Examination Results</h1>
        <p className="mt-1 text-sm text-slate-600">
          View submitted examinations, official release status, and detailed score breakdowns once released.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3" aria-busy="true">
            {[0, 1].map((idx) => (
              <div key={idx} className="h-24 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center space-y-1.5">
            <p className="text-sm font-semibold text-slate-900">No submitted examinations yet</p>
            <p className="text-xs text-slate-500">
              Completed examination attempts will appear here once submitted. Scores remain hidden until officially released.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {items.map((item) => {
              const statusMeta = STATUS_DISPLAY[item.resultStatus];
              return (
                <li key={item.sessionId} className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className={statusMeta.className}>{statusMeta.label}</span>
                      <span className="font-mono text-slate-700">
                        · {item.subjectCode ?? 'EXAM'}
                      </span>
                      <span className="text-slate-600">· {item.subjectName}</span>
                    </div>

                    <h2 className="font-display text-base font-bold text-slate-900">
                      {item.examTitle}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
                      <span>Attempt: {item.sessionStatus}</span>
                      {item.submittedAt && (
                        <span>· Submitted {new Date(item.submittedAt).toLocaleString()}</span>
                      )}
                      <span>· Max {item.maxMarks} marks (pass {item.passingMarks})</span>
                    </div>

                    {!item.resultsReleased ? (
                      <p className="text-xs text-slate-600 flex items-center gap-1.5 pt-0.5">
                        <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                        <span>
                          Results have not been released yet
                          {item.resultReleaseAt
                            ? ` (scheduled for ${new Date(item.resultReleaseAt).toLocaleString()})`
                            : '.'}
                        </span>
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700 font-mono tabular-nums pt-0.5">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                          {item.resultStatus === 'pending_review' ? (
                            <Clock className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                          )}
                          Total: {item.totalMarks} / {item.maxMarks}
                        </span>
                        <span>Objective: {item.objectiveMarks}</span>
                        <span>
                          Descriptive:{' '}
                          {item.descriptiveMarks === null ? 'Pending' : item.descriptiveMarks}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="shrink-0">
                    {item.resultsReleased ? (
                      <button
                        type="button"
                        onClick={() => void openDetail(item.sessionId)}
                        className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        View Score Breakdown
                      </button>
                    ) : (
                      <span className="inline-block px-3.5 py-2 text-xs font-medium text-slate-500 bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap">
                        Withheld
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
