import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, Plus, Search, Trash2, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type {
  BatchRecord,
  ExamDetailRecord,
  ExamRecord,
  ExamStatus,
  QuestionBankRecord,
  StudentRecord,
  SubjectRecord,
  TeacherRecord,
} from '../../shared/types';

const STATUS_STYLE: Record<ExamStatus, { label: string; className: string }> = {
  draft: { label: 'Draft', className: 'text-amber-700' },
  scheduled: { label: 'Scheduled', className: 'text-blue-800' },
  active: { label: 'Active', className: 'text-emerald-700' },
  completed: { label: 'Completed', className: 'text-slate-700' },
  archived: { label: 'Archived', className: 'text-slate-500' },
};

function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultWindowInputs(): { from: string; until: string } {
  const start = new Date(Date.now() + 5 * 60 * 1000);
  start.setSeconds(0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
  return {
    from: toLocalInputValue(start.toISOString()),
    until: toLocalInputValue(end.toISOString()),
  };
}

export function ExamsPage() {
  const { apiFetch } = useAuth();

  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [banks, setBanks] = useState<QuestionBankRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<ExamStatus | 'all'>('all');

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingExam, setEditingExam] = useState<ExamRecord | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [questionBankId, setQuestionBankId] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('45');
  const [availableFrom, setAvailableFrom] = useState('');
  const [availableUntil, setAvailableUntil] = useState('');
  const [resultReleaseAt, setResultReleaseAt] = useState('');
  const [totalMarks, setTotalMarks] = useState('20');
  const [passingMarks, setPassingMarks] = useState('8');
  const [questionsToSelect, setQuestionsToSelect] = useState('10');
  const [randomizeQuestions, setRandomizeQuestions] = useState(true);
  const [randomizeOptions, setRandomizeOptions] = useState(true);
  const [allowPreviousNavigation, setAllowPreviousNavigation] = useState(true);
  const [allowManualQrFallback, setAllowManualQrFallback] = useState(false);
  const [showExplanations, setShowExplanations] = useState(false);
  const [warningThreshold, setWarningThreshold] = useState('1');
  const [suspendThreshold, setSuspendThreshold] = useState('2');
  const [requireFullscreen, setRequireFullscreen] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Assignments Modal
  const [assignTarget, setAssignTarget] = useState<ExamDetailRecord | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [selectedTeachers, setSelectedTeachers] = useState<
    Record<string, { canSuspend: boolean; canResume: boolean }>
  >({});
  const [studentAssignSearch, setStudentAssignSearch] = useState('');
  const [assignError, setAssignError] = useState<string | null>(null);
  const [savingAssign, setSavingAssign] = useState(false);

  // Delete Confirm Modal
  const [deleteTarget, setDeleteTarget] = useState<ExamRecord | null>(null);

  const loadReferenceData = useCallback(async () => {
    const [subRes, bankRes, batchRes, stuRes, tchRes] = await Promise.all([
      apiFetch<{ items: SubjectRecord[] }>('/api/admin/subjects'),
      apiFetch<{ items: QuestionBankRecord[] }>('/api/admin/question-banks'),
      apiFetch<{ items: BatchRecord[] }>('/api/admin/batches'),
      apiFetch<{ items: StudentRecord[] }>('/api/admin/students?status=active'),
      apiFetch<{ items: TeacherRecord[] }>('/api/admin/teachers?status=active'),
    ]);
    setSubjects(subRes.items);
    setBanks(bankRes.items);
    setBatches(batchRes.items.filter((b) => b.isActive));
    setStudents(stuRes.items);
    setTeachers(tchRes.items);
  }, [apiFetch]);

  const loadExams = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (subjectFilter !== 'all') qs.set('subjectId', subjectFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);

      const res = await apiFetch<{ items: ExamRecord[] }>(`/api/admin/exams?${qs.toString()}`);
      setExams(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load examinations.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, search, subjectFilter, statusFilter]);

  useEffect(() => {
    void loadReferenceData().catch((err) => {
      setError(err instanceof Error ? err.message : 'Unable to load reference data.');
    });
  }, [loadReferenceData]);

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  const matchingBanks = useMemo(
    () => banks.filter((b) => !subjectId || b.subjectId === subjectId),
    [banks, subjectId]
  );

  const openCreateModal = () => {
    const firstSubject = subjects[0]?.id ?? '';
    const firstBank = banks.find((b) => b.subjectId === firstSubject)?.id ?? banks[0]?.id ?? '';
    const win = defaultWindowInputs();

    setEditingExam(null);
    setTitle('');
    setDescription('');
    setInstructions('Answer each question carefully. Your responses are saved automatically.');
    setSubjectId(firstSubject);
    setQuestionBankId(firstBank);
    setDurationMinutes('45');
    setAvailableFrom(win.from);
    setAvailableUntil(win.until);
    setResultReleaseAt('');
    setTotalMarks('20');
    setPassingMarks('8');
    setQuestionsToSelect('10');
    setRandomizeQuestions(true);
    setRandomizeOptions(true);
    setAllowPreviousNavigation(true);
    setAllowManualQrFallback(false);
    setShowExplanations(false);
    setWarningThreshold('1');
    setSuspendThreshold('2');
    setRequireFullscreen(true);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (exam: ExamRecord) => {
    setEditingExam(exam);
    setTitle(exam.title);
    setDescription(exam.description);
    setInstructions(exam.instructions);
    setSubjectId(exam.subjectId);
    setQuestionBankId(exam.questionBankId);
    setDurationMinutes(String(Math.round(exam.durationSeconds / 60)));
    setAvailableFrom(toLocalInputValue(exam.availableFrom));
    setAvailableUntil(toLocalInputValue(exam.availableUntil));
    setResultReleaseAt(exam.resultReleaseAt ? toLocalInputValue(exam.resultReleaseAt) : '');
    setTotalMarks(String(exam.totalMarks));
    setPassingMarks(String(exam.passingMarks));
    setQuestionsToSelect(String(exam.questionsToSelect));
    setRandomizeQuestions(exam.randomizeQuestions);
    setRandomizeOptions(exam.randomizeOptions);
    setAllowPreviousNavigation(exam.allowPreviousNavigation);
    setAllowManualQrFallback(exam.allowManualQrFallback);
    setShowExplanations(exam.showExplanations);
    setWarningThreshold(String(exam.violationPolicy.warningThreshold));
    setSuspendThreshold(String(exam.violationPolicy.suspendThreshold));
    setRequireFullscreen(exam.violationPolicy.requireFullscreen);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubjectChange = (nextSubjectId: string) => {
    setSubjectId(nextSubjectId);
    const compatible = banks.filter((b) => b.subjectId === nextSubjectId);
    setQuestionBankId(compatible[0]?.id ?? '');
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const mins = Number(durationMinutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 480) {
      setFormError('Duration must be between 1 and 480 minutes.');
      return;
    }

    const fromDate = new Date(availableFrom);
    const untilDate = new Date(availableUntil);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(untilDate.getTime())) {
      setFormError('Start and closing dates must be valid.');
      return;
    }

    const payload = {
      title,
      description,
      instructions,
      subjectId,
      questionBankId,
      durationSeconds: Math.round(mins * 60),
      availableFrom: fromDate.toISOString(),
      availableUntil: untilDate.toISOString(),
      resultReleaseAt: resultReleaseAt.trim() ? new Date(resultReleaseAt).toISOString() : null,
      totalMarks: Number(totalMarks),
      passingMarks: Number(passingMarks),
      questionsToSelect: Number(questionsToSelect),
      randomizeQuestions,
      randomizeOptions,
      allowPreviousNavigation,
      allowManualQrFallback,
      showExplanations,
      violationPolicy: {
        warningThreshold: Number(warningThreshold),
        suspendThreshold: Number(suspendThreshold),
        requireFullscreen,
      },
    };

    setSaving(true);
    try {
      if (editingExam) {
        await apiFetch(`/api/admin/exams/${editingExam.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/exams', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await loadExams();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save examination.');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (exam: ExamRecord, nextStatus: ExamStatus) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/exams/${exam.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update examination status.');
    }
  };

  const openAssignmentsModal = async (examId: string) => {
    setAssignError(null);
    setStudentAssignSearch('');
    try {
      const res = await apiFetch<{ item: ExamDetailRecord }>(`/api/admin/exams/${examId}`);
      const detail = res.item;
      setAssignTarget(detail);
      setSelectedBatchIds(detail.assignedBatches.map((b) => b.batchId));
      setSelectedStudentIds(detail.assignedStudents.map((s) => s.studentId));
      const teacherMap: Record<string, { canSuspend: boolean; canResume: boolean }> = {};
      for (const t of detail.assignedTeachers) {
        teacherMap[t.teacherId] = { canSuspend: t.canSuspend, canResume: t.canResume };
      }
      setSelectedTeachers(teacherMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load examination assignments.');
    }
  };

  const handleSaveAssignments = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget) return;
    setAssignError(null);
    setSavingAssign(true);
    try {
      await apiFetch(`/api/admin/exams/${assignTarget.id}/assignments`, {
        method: 'PUT',
        body: JSON.stringify({
          batchIds: selectedBatchIds,
          studentIds: selectedStudentIds,
          teachers: Object.entries(selectedTeachers).map(([teacherId, perms]) => ({
            teacherId,
            canSuspend: perms.canSuspend,
            canResume: perms.canResume,
          })),
        }),
      });
      setAssignTarget(null);
      await loadExams();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Unable to save assignments.');
    } finally {
      setSavingAssign(false);
    }
  };

  const handleDeleteExam = async () => {
    if (!deleteTarget) return;
    setError(null);
    try {
      await apiFetch(`/api/admin/exams/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete examination.');
      setDeleteTarget(null);
    }
  };

  const filteredAssignStudents = useMemo(() => {
    const q = studentAssignSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.studentNumber.toLowerCase().includes(q) ||
        (s.batchName ?? '').toLowerCase().includes(q)
    );
  }, [students, studentAssignSearch]);

  const readyToCreate = subjects.length > 0 && banks.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Examinations</h1>
          <p className="mt-1 text-sm text-slate-600">
            Configure exam windows, question selection, monitoring thresholds, and batch or invigilator assignments.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          disabled={!readyToCreate}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Create examination</span>
        </button>
      </div>

      {!readyToCreate && !loading && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
          Create at least one Subject and one Question Bank with published questions before configuring an examination.
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search examinations"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search exam title, subject, or question bank..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
          />
        </div>
        <select
          aria-label="Filter examinations by subject"
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
        >
          <option value="all">All subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code ? `${s.code} · ${s.name}` : s.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter examinations by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ExamStatus | 'all')}
          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
        >
          <option value="all">All statuses</option>
          <option value="draft">Draft</option>
          <option value="scheduled">Scheduled</option>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Exam List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && exams.length === 0 ? (
          <div className="p-6 space-y-3" aria-busy="true">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-20 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : exams.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-900">No examinations found</p>
            <p className="text-sm text-slate-500">
              Create an examination, assign batches or students and invigilators, then schedule or activate it.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {exams.map((exam) => {
              const statusInfo = STATUS_STYLE[exam.status];
              const durationMins = Math.round(exam.durationSeconds / 60);
              const enoughQuestions = exam.publishedQuestionsInBank >= exam.questionsToSelect;

              return (
                <li key={exam.id} className="p-5 hover:bg-slate-50/60 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span className={`font-semibold ${statusInfo.className}`}>{statusInfo.label}</span>
                        <span className="font-mono text-slate-700">
                          · {exam.subjectCode ?? 'SUBJECT'}
                        </span>
                        <span className="text-slate-600">· {exam.subjectName}</span>
                        <span className="text-slate-500">· Bank: {exam.questionBankName}</span>
                      </div>

                      <h2 className="font-display text-base font-bold text-slate-900">{exam.title}</h2>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                          <CalendarClock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span>
                            {new Date(exam.availableFrom).toLocaleString()} –{' '}
                            {new Date(exam.availableUntil).toLocaleString()}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums">· {durationMins} min</span>
                        <span className="font-mono tabular-nums">
                          · {exam.questionsToSelect} questions ({exam.publishedQuestionsInBank} published)
                        </span>
                        <span className="font-mono tabular-nums">
                          · {exam.totalMarks} marks (pass {exam.passingMarks})
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                        <span>
                          Assignments: {exam.assignedBatchCount} batches · {exam.assignedStudentCount} direct students ·{' '}
                          {exam.assignedTeacherCount} invigilators
                        </span>
                        <span>
                          · Policy: warn at {exam.violationPolicy.warningThreshold}, suspend at{' '}
                          {exam.violationPolicy.suspendThreshold}
                        </span>
                        <span>
                          · Explanations: {exam.showExplanations ? 'Shown after release' : 'Hidden'}
                        </span>
                        {!enoughQuestions && (
                          <span className="font-semibold text-amber-700">
                            · Needs {exam.questionsToSelect - exam.publishedQuestionsInBank} more published questions
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void openAssignmentsModal(exam.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        <Users className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Assign</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditModal(exam)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                      >
                        Edit
                      </button>

                      {exam.status === 'draft' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(exam, 'scheduled')}
                            className="px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-50 rounded-lg cursor-pointer"
                          >
                            Schedule
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(exam, 'active')}
                            className="px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                          >
                            Activate
                          </button>
                        </>
                      )}

                      {exam.status === 'scheduled' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(exam, 'active')}
                            className="px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                          >
                            Activate
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(exam, 'draft')}
                            className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                          >
                            Move to draft
                          </button>
                        </>
                      )}

                      {exam.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => void handleStatusChange(exam, 'completed')}
                          className="px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                        >
                          Complete
                        </button>
                      )}

                      {exam.status !== 'archived' && (
                        <button
                          type="button"
                          onClick={() => void handleStatusChange(exam, 'archived')}
                          className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                        >
                          Archive
                        </button>
                      )}

                      {exam.status === 'archived' && (
                        <button
                          type="button"
                          onClick={() => void handleStatusChange(exam, 'draft')}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                        >
                          Restore draft
                        </button>
                      )}

                      {(exam.status === 'draft' || exam.status === 'archived') && exam.sessionCount === 0 && (
                        <button
                          type="button"
                          aria-label={`Delete ${exam.title}`}
                          onClick={() => setDeleteTarget(exam)}
                          className="p-1.5 text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Create / Edit Exam Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="exam-modal-title"
            className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 id="exam-modal-title" className="font-display text-lg font-bold text-slate-900">
                {editingExam ? 'Edit examination' : 'Create examination'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-sm text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleSaveExam} className="overflow-y-auto p-6 space-y-4">
              {formError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                  {formError}
                </div>
              )}

              <div>
                <label htmlFor="ex-title" className="block text-xs font-semibold text-slate-700">
                  Examination title
                </label>
                <input
                  id="ex-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Midterm Examination — Algorithms"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ex-subject" className="block text-xs font-semibold text-slate-700">
                    Subject
                  </label>
                  <select
                    id="ex-subject"
                    required
                    value={subjectId}
                    onChange={(e) => handleSubjectChange(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code ? `${s.code} · ${s.name}` : s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="ex-bank" className="block text-xs font-semibold text-slate-700">
                    Question bank
                  </label>
                  <select
                    id="ex-bank"
                    required
                    value={questionBankId}
                    onChange={(e) => setQuestionBankId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    {matchingBanks.length === 0 ? (
                      <option value="">No banks for selected subject</option>
                    ) : (
                      matchingBanks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.publishedCount} published)
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="ex-duration" className="block text-xs font-semibold text-slate-700">
                    Duration (min)
                  </label>
                  <input
                    id="ex-duration"
                    type="number"
                    min="1"
                    max="480"
                    required
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ex-qcount" className="block text-xs font-semibold text-slate-700">
                    Questions to select
                  </label>
                  <input
                    id="ex-qcount"
                    type="number"
                    min="1"
                    max="500"
                    required
                    value={questionsToSelect}
                    onChange={(e) => setQuestionsToSelect(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ex-total" className="block text-xs font-semibold text-slate-700">
                    Total marks
                  </label>
                  <input
                    id="ex-total"
                    type="number"
                    step="0.5"
                    min="0.5"
                    required
                    value={totalMarks}
                    onChange={(e) => setTotalMarks(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ex-pass" className="block text-xs font-semibold text-slate-700">
                    Passing marks
                  </label>
                  <input
                    id="ex-pass"
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={passingMarks}
                    onChange={(e) => setPassingMarks(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ex-from" className="block text-xs font-semibold text-slate-700">
                    Available from
                  </label>
                  <input
                    id="ex-from"
                    type="datetime-local"
                    required
                    value={availableFrom}
                    onChange={(e) => setAvailableFrom(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ex-until" className="block text-xs font-semibold text-slate-700">
                    Available until
                  </label>
                  <input
                    id="ex-until"
                    type="datetime-local"
                    required
                    value={availableUntil}
                    onChange={(e) => setAvailableUntil(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                <div>
                  <label htmlFor="ex-release" className="block text-xs font-semibold text-slate-700">
                    Scheduled result release (optional)
                  </label>
                  <input
                    id="ex-release"
                    type="datetime-local"
                    value={resultReleaseAt}
                    onChange={(e) => setResultReleaseAt(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 pb-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showExplanations}
                    onChange={(e) => setShowExplanations(e.target.checked)}
                  />
                  <span>Show answer explanations to students after results are released</span>
                </label>
              </div>

              <div>
                <label htmlFor="ex-desc" className="block text-xs font-semibold text-slate-700">
                  Description (optional)
                </label>
                <input
                  id="ex-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Covers modules 1 through 4"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="ex-inst" className="block text-xs font-semibold text-slate-700">
                  Candidate instructions
                </label>
                <textarea
                  id="ex-inst"
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                <p className="text-xs font-semibold text-slate-800">Delivery & Integrity Policy</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-700">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={randomizeQuestions}
                      onChange={(e) => setRandomizeQuestions(e.target.checked)}
                    />
                    <span>Randomize question order per student</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={randomizeOptions}
                      onChange={(e) => setRandomizeOptions(e.target.checked)}
                    />
                    <span>Randomize MCQ options</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowPreviousNavigation}
                      onChange={(e) => setAllowPreviousNavigation(e.target.checked)}
                    />
                    <span>Allow previous-question navigation</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowManualQrFallback}
                      onChange={(e) => setAllowManualQrFallback(e.target.checked)}
                    />
                    <span>Allow manual token fallback on scanner</span>
                  </label>
                </div>

                <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div>
                    <label htmlFor="ex-warn" className="block text-xs font-medium text-slate-700">
                      Warning threshold
                    </label>
                    <input
                      id="ex-warn"
                      type="number"
                      min="0"
                      max="20"
                      value={warningThreshold}
                      onChange={(e) => setWarningThreshold(e.target.value)}
                      className="mt-1 w-full px-3 py-1.5 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="ex-susp" className="block text-xs font-medium text-slate-700">
                      Auto-suspend threshold
                    </label>
                    <input
                      id="ex-susp"
                      type="number"
                      min="1"
                      max="20"
                      value={suspendThreshold}
                      onChange={(e) => setSuspendThreshold(e.target.value)}
                      className="mt-1 w-full px-3 py-1.5 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 pb-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireFullscreen}
                      onChange={(e) => setRequireFullscreen(e.target.checked)}
                    />
                    <span>Request fullscreen on start</span>
                  </label>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !questionBankId}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save examination'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assignments Modal */}
      {assignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-modal-title"
            className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 id="assign-modal-title" className="font-display text-lg font-bold text-slate-900">
                  Assign Examination
                </h2>
                <p className="text-xs text-slate-500">{assignTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setAssignTarget(null)}
                className="text-sm text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleSaveAssignments} className="overflow-y-auto p-6 space-y-5">
              {assignError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                  {assignError}
                </div>
              )}

              {/* Batches */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-800">
                  Student Batches ({selectedBatchIds.length} selected)
                </p>
                {batches.length === 0 ? (
                  <p className="text-xs text-slate-500">No active batches available.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    {batches.map((b) => {
                      const checked = selectedBatchIds.includes(b.id);
                      return (
                        <label key={b.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedBatchIds((prev) =>
                                checked ? prev.filter((id) => id !== b.id) : [...prev, b.id]
                              )
                            }
                          />
                          <span className="truncate font-medium">{b.name}</span>
                          <span className="font-mono text-slate-500 shrink-0">({b.studentCount})</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Direct Students */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-semibold text-slate-800">
                    Individual Students ({selectedStudentIds.length} selected)
                  </p>
                  <input
                    type="search"
                    aria-label="Filter students to assign"
                    value={studentAssignSearch}
                    onChange={(e) => setStudentAssignSearch(e.target.value)}
                    placeholder="Filter students..."
                    className="w-48 px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                {filteredAssignStudents.length === 0 ? (
                  <p className="text-xs text-slate-500">No active students match filter.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    {filteredAssignStudents.map((s) => {
                      const checked = selectedStudentIds.includes(s.id);
                      return (
                        <label key={s.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedStudentIds((prev) =>
                                checked ? prev.filter((id) => id !== s.id) : [...prev, s.id]
                              )
                            }
                          />
                          <span className="font-mono text-slate-500 shrink-0">{s.studentNumber}</span>
                          <span className="truncate">{s.fullName}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Teacher Invigilators */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-800">
                  Assigned Invigilators / Teachers ({Object.keys(selectedTeachers).length} selected)
                </p>
                {teachers.length === 0 ? (
                  <p className="text-xs text-slate-500">No active teacher accounts available.</p>
                ) : (
                  <div className="space-y-2 max-h-44 overflow-y-auto p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    {teachers.map((t) => {
                      const perms = selectedTeachers[t.id];
                      const checked = Boolean(perms);
                      return (
                        <div
                          key={t.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700"
                        >
                          <label className="inline-flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedTeachers((prev) => {
                                  const next = { ...prev };
                                  if (checked) {
                                    delete next[t.id];
                                  } else {
                                    next[t.id] = { canSuspend: true, canResume: true };
                                  }
                                  return next;
                                })
                              }
                            />
                            <span className="font-medium">{t.fullName}</span>
                            {t.employeeNumber && (
                              <span className="font-mono text-slate-500">({t.employeeNumber})</span>
                            )}
                          </label>
                          {checked && perms && (
                            <div className="inline-flex items-center gap-3 text-[11px] text-slate-600">
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={perms.canSuspend}
                                  onChange={(e) =>
                                    setSelectedTeachers((prev) => ({
                                      ...prev,
                                      [t.id]: { ...perms, canSuspend: e.target.checked },
                                    }))
                                  }
                                />
                                <span>Can suspend</span>
                              </label>
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={perms.canResume}
                                  onChange={(e) =>
                                    setSelectedTeachers((prev) => ({
                                      ...prev,
                                      [t.id]: { ...perms, canResume: e.target.checked },
                                    }))
                                  }
                                />
                                <span>Can resume</span>
                              </label>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="pt-2 flex justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setAssignTarget(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAssign}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {savingAssign ? 'Saving...' : 'Save assignments'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Exam Confirm */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Delete examination?</h2>
            <p className="text-sm text-slate-600">
              Permanently delete <strong>{deleteTarget.title}</strong>? Only unused draft or archived exams can be deleted.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteExam()}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
