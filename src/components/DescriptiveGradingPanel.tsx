import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type {
  DescriptiveGradingQueueSnapshot,
  DescriptiveQueueItem,
  GradeDescriptiveResponseResult,
} from '../shared/types';

export interface GradingExamOption {
  id: string;
  title: string;
  subjectCode?: string | null;
}

interface DescriptiveGradingPanelProps {
  apiBase: '/api/teacher' | '/api/admin';
  exams: GradingExamOption[];
  selectedExamId: string;
  onExamChange: (examId: string) => void;
  onGraded?: (result: GradeDescriptiveResponseResult) => void;
}

interface DraftGradeState {
  marks: string;
  feedback: string;
  saving: boolean;
  error: string | null;
  savedNote: string | null;
}

export function DescriptiveGradingPanel({
  apiBase,
  exams,
  selectedExamId,
  onExamChange,
  onGraded,
}: DescriptiveGradingPanelProps) {
  const { apiFetch } = useAuth();

  const [statusFilter, setStatusFilter] = useState<'pending' | 'graded' | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [snapshot, setSnapshot] = useState<DescriptiveGradingQueueSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSavedBanner, setLastSavedBanner] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftGradeState>>({});

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedExamId && selectedExamId !== 'all') qs.set('examId', selectedExamId);
      qs.set('status', statusFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const res = await apiFetch<{ item: DescriptiveGradingQueueSnapshot }>(
        `${apiBase}/grading-queue?${qs.toString()}`
      );
      setSnapshot(res.item);
      setDrafts((prev) => {
        const next: Record<string, DraftGradeState> = {};
        for (const item of res.item.items) {
          const key = `${item.sessionId}:${item.questionId}`;
          const existingPrev = prev[key];
          next[key] = {
            marks:
              existingPrev?.marks !== undefined && existingPrev.saving
                ? existingPrev.marks
                : item.existingGrade
                  ? String(item.existingGrade.awardedMarks)
                  : '',
            feedback:
              existingPrev?.feedback !== undefined && existingPrev.saving
                ? existingPrev.feedback
                : item.existingGrade?.feedback ?? '',
            saving: false,
            error: null,
            savedNote: existingPrev?.savedNote ?? null,
          };
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load descriptive grading queue.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, apiFetch, searchQuery, selectedExamId, statusFilter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const updateDraft = (key: string, patch: Partial<DraftGradeState>) => {
    setDrafts((prev) => ({
      ...prev,
      [key]: {
        marks: prev[key]?.marks ?? '',
        feedback: prev[key]?.feedback ?? '',
        saving: prev[key]?.saving ?? false,
        error: prev[key]?.error ?? null,
        savedNote: prev[key]?.savedNote ?? null,
        ...patch,
      },
    }));
  };

  const handleSaveGrade = async (e: React.FormEvent, item: DescriptiveQueueItem) => {
    e.preventDefault();
    const key = `${item.sessionId}:${item.questionId}`;
    const draft = drafts[key] ?? {
      marks: item.existingGrade ? String(item.existingGrade.awardedMarks) : '',
      feedback: item.existingGrade?.feedback ?? '',
      saving: false,
      error: null,
      savedNote: null,
    };

    const numericMarks = Number(draft.marks);
    if (draft.marks.trim() === '' || Number.isNaN(numericMarks)) {
      updateDraft(key, { error: 'Enter numeric marks before saving.', savedNote: null });
      return;
    }
    if (numericMarks < 0 || numericMarks > item.maxMarks) {
      updateDraft(key, {
        error: `Marks must be between 0 and ${item.maxMarks}.`,
        savedNote: null,
      });
      return;
    }

    updateDraft(key, { saving: true, error: null, savedNote: null });
    try {
      const res = await apiFetch<{ item: GradeDescriptiveResponseResult }>(
        `${apiBase}/grading/${item.sessionId}/questions/${item.questionId}`,
        {
          method: 'POST',
          body: JSON.stringify({
            awardedMarks: numericMarks,
            feedback: draft.feedback,
          }),
        }
      );
      const updated = res.item;
      const statusText =
        updated.resultStatus === 'pending_review'
          ? `Pending Review (${updated.pendingDescriptiveCount} descriptive left)`
          : updated.resultStatus === 'passed'
            ? 'Passed'
            : 'Failed';
      const note = `Saved ${updated.awardedMarks} / ${item.maxMarks} for ${item.studentName} · Session total ${updated.totalMarks} / ${updated.maxExamMarks} (${statusText})`;
      setLastSavedBanner(note);
      updateDraft(key, {
        saving: false,
        error: null,
        savedNote: note,
      });
      onGraded?.(updated);
      await loadQueue();
    } catch (err) {
      updateDraft(key, {
        saving: false,
        error: err instanceof Error ? err.message : 'Unable to save grade.',
      });
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter & Queue Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label htmlFor="grading-exam-filter" className="block text-xs font-semibold text-slate-700">
              Examination
            </label>
            <select
              id="grading-exam-filter"
              value={selectedExamId}
              onChange={(e) => onExamChange(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
            >
              <option value="all">All examinations</option>
              {exams.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.subjectCode ? `${exam.subjectCode} · ${exam.title}` : exam.title}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2 flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1">
              <label htmlFor="grading-search" className="block text-xs font-semibold text-slate-700">
                Search candidates or prompts
              </label>
              <div className="relative mt-1">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  id="grading-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Student name, student ID, batch, or question prompt..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadQueue()}
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh queue</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'pending', label: 'Pending Review', count: snapshot?.pendingCount ?? 0 },
                { id: 'graded', label: 'Graded', count: snapshot?.gradedCount ?? 0 },
                { id: 'all', label: 'All Responses', count: snapshot?.totalCount ?? 0 },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                    active
                      ? 'bg-blue-900 text-white border-blue-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              );
            })}
          </div>
          {snapshot && (
            <p className="text-xs text-slate-500 tabular-nums">
              Showing {snapshot.items.length} of {snapshot.totalCount} descriptive submissions
            </p>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {lastSavedBanner && (
        <div
          role="status"
          className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{lastSavedBanner}</span>
        </div>
      )}

      {loading && !snapshot ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : snapshot && snapshot.items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-1.5">
          <p className="text-sm font-semibold text-slate-900">
            {statusFilter === 'pending'
              ? 'No descriptive responses pending review'
              : 'No descriptive submissions match these filters'}
          </p>
          <p className="text-xs text-slate-500">
            Short-text and long-text answers submitted by students appear here once their attempt closes.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {(snapshot?.items ?? []).map((item) => {
            const key = `${item.sessionId}:${item.questionId}`;
            const draft = drafts[key] ?? {
              marks: item.existingGrade ? String(item.existingGrade.awardedMarks) : '',
              feedback: item.existingGrade?.feedback ?? '',
              saving: false,
              error: null,
              savedNote: null,
            };

            return (
              <article
                key={key}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span
                        className={`font-semibold ${
                          item.existingGrade ? 'text-emerald-700' : 'text-amber-800'
                        }`}
                      >
                        {item.existingGrade ? 'Graded' : 'Pending Review'}
                      </span>
                      <span className="font-mono text-slate-700">
                        · {item.subjectCode ?? 'EXAM'}
                      </span>
                      <span className="text-slate-600">· {item.examTitle}</span>
                      <span className="text-slate-500">
                        · {item.questionType === 'long_text' ? 'Long Essay' : 'Short Answer'} (Q
                        {item.displayOrder})
                      </span>
                    </div>
                    <h3 className="font-display text-base font-bold text-slate-900">
                      {item.studentName}{' '}
                      <span className="font-mono text-xs font-normal text-slate-500 tabular-nums">
                        · {item.studentNumber}
                        {item.batchName ? ` · ${item.batchName}` : ''}
                      </span>
                    </h3>
                  </div>

                  <div className="text-right shrink-0 space-y-0.5">
                    <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      Max {item.maxMarks} marks
                    </p>
                    {item.submittedAt && (
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Submitted {new Date(item.submittedAt).toLocaleString()}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-500">
                      Question Prompt ({item.topic})
                    </p>
                    <p className="mt-1 text-sm text-slate-900 whitespace-pre-wrap">{item.prompt}</p>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5">
                      <p className="text-xs font-semibold text-slate-700">Candidate Response</p>
                      <p
                        className={`text-sm whitespace-pre-wrap ${
                          item.answerText.trim() ? 'text-slate-900' : 'text-slate-400 italic'
                        }`}
                      >
                        {item.answerText.trim() ? item.answerText : 'No response submitted'}
                      </p>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
                      <p className="text-xs font-semibold text-slate-700">
                        Reference Answer &amp; Rubric
                      </p>
                      {item.referenceAnswer ? (
                        <p className="text-xs text-slate-800 whitespace-pre-wrap">
                          <span className="font-semibold">Model answer:</span> {item.referenceAnswer}
                        </p>
                      ) : null}
                      {item.gradingRubric ? (
                        <p className="text-xs text-slate-700 whitespace-pre-wrap">
                          <span className="font-semibold">Rubric:</span> {item.gradingRubric}
                        </p>
                      ) : null}
                      {!item.referenceAnswer && !item.gradingRubric && (
                        <p className="text-xs text-slate-500">
                          No reference answer or rubric attached to this question.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={(e) => void handleSaveGrade(e, item)}
                  className="pt-3 border-t border-slate-200 space-y-3"
                >
                  {draft.error && (
                    <div
                      role="alert"
                      className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800"
                    >
                      {draft.error}
                    </div>
                  )}
                  {draft.savedNote && (
                    <div
                      role="status"
                      className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 flex items-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{draft.savedNote}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`marks-${key}`}
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Awarded Marks (0 – {item.maxMarks})
                      </label>
                      <input
                        id={`marks-${key}`}
                        type="number"
                        step="0.5"
                        min="0"
                        max={item.maxMarks}
                        required
                        value={draft.marks}
                        onChange={(e) =>
                          updateDraft(key, { marks: e.target.value, error: null, savedNote: null })
                        }
                        className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                      />
                    </div>

                    <div className="sm:col-span-7">
                      <label
                        htmlFor={`feedback-${key}`}
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Grader Comment / Feedback (optional)
                      </label>
                      <textarea
                        id={`feedback-${key}`}
                        rows={2}
                        maxLength={2000}
                        value={draft.feedback}
                        onChange={(e) =>
                          updateDraft(key, {
                            feedback: e.target.value,
                            error: null,
                            savedNote: null,
                          })
                        }
                        placeholder="Constructive evaluation note shown to student once results release..."
                        className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                      />
                    </div>

                    <div className="sm:col-span-2 sm:pt-5 flex justify-end">
                      <button
                        type="submit"
                        disabled={draft.saving}
                        className="w-full sm:w-auto px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {draft.saving
                          ? 'Saving...'
                          : item.existingGrade
                            ? 'Update Grade'
                            : 'Save Grade'}
                      </button>
                    </div>
                  </div>

                  {item.existingGrade && (
                    <p className="text-xs text-slate-500 font-mono tabular-nums">
                      Last graded by {item.existingGrade.gradedByName ?? 'Staff'} on{' '}
                      {new Date(item.existingGrade.gradedAt).toLocaleString()}
                    </p>
                  )}
                </form>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
