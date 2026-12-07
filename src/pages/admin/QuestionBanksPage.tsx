import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  Eye,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type {
  BulkQuestionImportResult,
  MultiSelectScoring,
  QuestionBankRecord,
  QuestionDifficulty,
  QuestionRecord,
  QuestionStatus,
  QuestionType,
  StudentQuestionPayload,
  SubjectRecord,
} from '../../shared/types';

const SAMPLE_CSV_QUESTIONS = `question_type,prompt,marks,negative_marks,difficulty,topic,status,multi_select_scoring,option_1,option_2,option_3,option_4,correct_options,reference_answer,grading_rubric,explanation
mcq_single,"Which HTTP status code indicates that a client must authenticate to gain access to the requested resource?",2,0.5,easy,Web Security,published,,401 Unauthorized,403 Forbidden,404 Not Found,500 Internal Server Error,1,,,"401 Unauthorized means authentication is required or failed; 403 means authenticated but lacking permission."
mcq_single,"What is the worst-case time complexity of binary search on a sorted array of n elements?",2,0.5,easy,Algorithms,published,,O(1),O(log n),O(n),O(n log n),2,,,"Binary search halves the remaining search space on every comparison, yielding O(log n)."
mcq_single,"Which data structure strictly follows FIFO (First-In, First-Out) ordering?",1,0,easy,Data Structures,published,,Stack,Queue,Binary Heap,Hash Table,2,,,"A queue inserts at the rear and removes from the front."
mcq_single,"Which SQL clause is used to filter aggregated groups created by GROUP BY?",2,0.5,medium,Databases,published,,WHERE,ORDER BY,HAVING,DISTINCT,3,,,"WHERE filters individual rows before grouping; HAVING filters grouped aggregates."
mcq_multi,"Which of the following are core ACID properties of a relational database transaction? (Select all that apply)",3,0,medium,Databases,published,partial_credit,Atomicity,Availability,Isolation,Durability,"1,3,4",,,"ACID stands for Atomicity, Consistency, Isolation, and Durability."
mcq_multi,"Which HTTP methods are defined as idempotent by the HTTP specification? (Select all that apply)",3,0,hard,Web Architecture,published,exact_match,GET,POST,PUT,DELETE,"1,3,4",,,"Repeating GET, PUT, or DELETE produces the same server resource state; POST creates or triggers new actions."
mcq_single,"In TCP/IP networking, which protocol translates human-readable domain names into IP addresses?",1,0,easy,Networking,published,,DHCP,ARP,DNS,ICMP,3,,,"DNS (Domain Name System) resolves domain names to IP addresses."
short_text,"What does the acronym TLS stand for in secure network communications?",2,0,easy,Security,published,,,,,,Transport Layer Security,,"Accept 'Transport Layer Security' (case-insensitive)."
short_text,"Name the tree-traversal order (Preorder, Inorder, or Postorder) that visits nodes of a Binary Search Tree in ascending sorted order.",2,0,medium,Data Structures,published,,,,,,Inorder,,"Inorder traversal visits left subtree, root, then right subtree."
long_text,"Explain the difference between authentication and authorization in a web application, giving one concrete example of each.",5,0,medium,Security,published,,,,,,,"2 marks for defining authentication (verifying identity) with an example; 2 marks for defining authorization (checking permissions/roles) with an example; 1 mark for clarity.","Authentication confirms who the user is (e.g., signing in with email/password); authorization verifies what the user is permitted to do (e.g., allowing only admins to publish exams)."`;

const SAMPLE_JSON_QUESTIONS = JSON.stringify(
  [
    {
      questionType: 'mcq_single',
      prompt: 'Which HTTP status code indicates an unauthorized request?',
      marks: 2,
      difficulty: 'easy',
      topic: 'Web Security',
      status: 'published',
      options: [
        { optionText: '401 Unauthorized', isCorrect: true },
        { optionText: '404 Not Found', isCorrect: false },
        { optionText: '500 Internal Server Error', isCorrect: false },
        { optionText: '200 OK', isCorrect: false },
      ],
      explanation: '401 indicates missing or invalid authentication credentials.',
    },
    {
      questionType: 'mcq_multi',
      prompt: 'Which of the following are ACID database properties? (Select all that apply)',
      marks: 3,
      difficulty: 'medium',
      topic: 'Databases',
      status: 'published',
      multiSelectScoring: 'partial_credit',
      options: [
        { optionText: 'Atomicity', isCorrect: true },
        { optionText: 'Availability', isCorrect: false },
        { optionText: 'Isolation', isCorrect: true },
        { optionText: 'Durability', isCorrect: true },
      ],
    },
    {
      questionType: 'short_text',
      prompt: 'What does DNS stand for?',
      marks: 2,
      difficulty: 'easy',
      topic: 'Networking',
      status: 'published',
      referenceAnswer: 'Domain Name System',
      caseSensitive: false,
    },
  ],
  null,
  2
);

const TYPE_LABELS: Record<QuestionType, string> = {
  mcq_single: 'Single MCQ',
  mcq_multi: 'Multi-select MCQ',
  short_text: 'Short Text',
  long_text: 'Long Descriptive',
};

const DIFFICULTY_LABELS: Record<QuestionDifficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

const STATUS_STYLE: Record<QuestionStatus, { label: string; className: string }> = {
  draft: { label: 'Draft', className: 'text-amber-700' },
  published: { label: 'Published', className: 'text-emerald-700' },
  archived: { label: 'Archived', className: 'text-slate-500' },
};

interface EditableOption {
  id?: string;
  optionText: string;
  isCorrect: boolean;
}

const DEFAULT_OPTIONS: EditableOption[] = [
  { optionText: '', isCorrect: true },
  { optionText: '', isCorrect: false },
  { optionText: '', isCorrect: false },
  { optionText: '', isCorrect: false },
];

export function QuestionBanksPage() {
  const { apiFetch } = useAuth();

  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [banks, setBanks] = useState<QuestionBankRecord[]>([]);
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);

  const [loadingBanks, setLoadingBanks] = useState(true);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [bankSearch, setBankSearch] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('all');
  const [qSearch, setQSearch] = useState('');
  const [qTypeFilter, setQTypeFilter] = useState<QuestionType | 'all'>('all');
  const [qDifficultyFilter, setQDifficultyFilter] = useState<QuestionDifficulty | 'all'>('all');
  const [qStatusFilter, setQStatusFilter] = useState<QuestionStatus | 'all'>('all');

  // Bank Modal
  const [bankModalOpen, setBankModalOpen] = useState(false);
  const [editingBank, setEditingBank] = useState<QuestionBankRecord | null>(null);
  const [bankName, setBankName] = useState('');
  const [bankSubjectId, setBankSubjectId] = useState('');
  const [bankDescription, setBankDescription] = useState('');
  const [bankFormError, setBankFormError] = useState<string | null>(null);
  const [savingBank, setSavingBank] = useState(false);
  const [deleteBankTarget, setDeleteBankTarget] = useState<QuestionBankRecord | null>(null);

  // Question Modal
  const [qModalOpen, setQModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionRecord | null>(null);
  const [qType, setQType] = useState<QuestionType>('mcq_single');
  const [qTopic, setQTopic] = useState('');
  const [qPrompt, setQPrompt] = useState('');
  const [qCodeBlock, setQCodeBlock] = useState('');
  const [qMediaUrl, setQMediaUrl] = useState('');
  const [qDifficulty, setQDifficulty] = useState<QuestionDifficulty>('medium');
  const [qMarks, setQMarks] = useState('1');
  const [qNegativeMarks, setQNegativeMarks] = useState('0');
  const [qShuffleOptions, setQShuffleOptions] = useState(true);
  const [qMultiScoring, setQMultiScoring] = useState<MultiSelectScoring>('exact_match');
  const [qMaxLength, setQMaxLength] = useState('');
  const [qReferenceAnswer, setQReferenceAnswer] = useState('');
  const [qCaseSensitive, setQCaseSensitive] = useState(false);
  const [qGradingRubric, setQGradingRubric] = useState('');
  const [qExplanation, setQExplanation] = useState('');
  const [qStatus, setQStatus] = useState<QuestionStatus>('draft');
  const [qOptions, setQOptions] = useState<EditableOption[]>(DEFAULT_OPTIONS);
  const [qFormError, setQFormError] = useState<string | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);

  // Delete question modal
  const [deleteQTarget, setDeleteQTarget] = useState<QuestionRecord | null>(null);

  // Preview modal
  const [previewQuestion, setPreviewQuestion] = useState<QuestionRecord | null>(null);
  const [studentPreview, setStudentPreview] = useState<StudentQuestionPayload | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [showStaffKey, setShowStaffKey] = useState(false);

  // Bulk import modal
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkFormat, setBulkFormat] = useState<'csv' | 'json'>('csv');
  const [bulkContent, setBulkContent] = useState('');
  const [bulkDefaultStatus, setBulkDefaultStatus] = useState<QuestionStatus>('published');
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkQuestionImportResult | null>(null);

  const loadSubjectsAndBanks = useCallback(async () => {
    setLoadingBanks(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (bankSubjectFilter !== 'all') qs.set('subjectId', bankSubjectFilter);
      if (bankSearch.trim()) qs.set('search', bankSearch.trim());

      const [subRes, bankRes] = await Promise.all([
        apiFetch<{ items: SubjectRecord[] }>('/api/admin/subjects'),
        apiFetch<{ items: QuestionBankRecord[] }>(`/api/admin/question-banks?${qs.toString()}`),
      ]);
      setSubjects(subRes.items);
      setBanks(bankRes.items);
      setSelectedBankId((prev) => {
        if (prev && bankRes.items.some((b) => b.id === prev)) return prev;
        return bankRes.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load question banks.');
    } finally {
      setLoadingBanks(false);
    }
  }, [apiFetch, bankSubjectFilter, bankSearch]);

  const loadQuestions = useCallback(
    async (bankId: string | null) => {
      if (!bankId) {
        setQuestions([]);
        return;
      }
      setLoadingQuestions(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        if (qSearch.trim()) qs.set('search', qSearch.trim());
        if (qTypeFilter !== 'all') qs.set('questionType', qTypeFilter);
        if (qDifficultyFilter !== 'all') qs.set('difficulty', qDifficultyFilter);
        if (qStatusFilter !== 'all') qs.set('status', qStatusFilter);

        const res = await apiFetch<{ items: QuestionRecord[] }>(
          `/api/admin/question-banks/${bankId}/questions?${qs.toString()}`
        );
        setQuestions(res.items);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load questions.');
      } finally {
        setLoadingQuestions(false);
      }
    },
    [apiFetch, qSearch, qTypeFilter, qDifficultyFilter, qStatusFilter]
  );

  useEffect(() => {
    void loadSubjectsAndBanks();
  }, [loadSubjectsAndBanks]);

  useEffect(() => {
    void loadQuestions(selectedBankId);
  }, [loadQuestions, selectedBankId]);

  const selectedBank = banks.find((b) => b.id === selectedBankId) ?? null;

  // --- Bank Handlers ---
  const openCreateBank = () => {
    setEditingBank(null);
    setBankName('');
    setBankSubjectId(subjects[0]?.id ?? '');
    setBankDescription('');
    setBankFormError(null);
    setBankModalOpen(true);
  };

  const openEditBank = (bank: QuestionBankRecord) => {
    setEditingBank(bank);
    setBankName(bank.name);
    setBankSubjectId(bank.subjectId);
    setBankDescription(bank.description);
    setBankFormError(null);
    setBankModalOpen(true);
  };

  const handleSaveBank = async (e: React.FormEvent) => {
    e.preventDefault();
    setBankFormError(null);
    setSavingBank(true);
    try {
      if (editingBank) {
        await apiFetch(`/api/admin/question-banks/${editingBank.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: bankName,
            subjectId: bankSubjectId,
            description: bankDescription,
          }),
        });
      } else {
        const res = await apiFetch<{ item: QuestionBankRecord }>('/api/admin/question-banks', {
          method: 'POST',
          body: JSON.stringify({
            name: bankName,
            subjectId: bankSubjectId,
            description: bankDescription,
          }),
        });
        setSelectedBankId(res.item.id);
      }
      setBankModalOpen(false);
      await loadSubjectsAndBanks();
    } catch (err) {
      setBankFormError(err instanceof Error ? err.message : 'Unable to save question bank.');
    } finally {
      setSavingBank(false);
    }
  };

  const handleDeleteBank = async () => {
    if (!deleteBankTarget) return;
    setError(null);
    try {
      await apiFetch(`/api/admin/question-banks/${deleteBankTarget.id}`, { method: 'DELETE' });
      setDeleteBankTarget(null);
      await loadSubjectsAndBanks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete question bank.');
      setDeleteBankTarget(null);
    }
  };

  // --- Question Handlers ---
  const openCreateQuestion = () => {
    setEditingQuestion(null);
    setQType('mcq_single');
    setQTopic('');
    setQPrompt('');
    setQCodeBlock('');
    setQMediaUrl('');
    setQDifficulty('medium');
    setQMarks('1');
    setQNegativeMarks('0');
    setQShuffleOptions(true);
    setQMultiScoring('exact_match');
    setQMaxLength('');
    setQReferenceAnswer('');
    setQCaseSensitive(false);
    setQGradingRubric('');
    setQExplanation('');
    setQStatus('draft');
    setQOptions(DEFAULT_OPTIONS.map((o) => ({ ...o })));
    setQFormError(null);
    setQModalOpen(true);
  };

  const openEditQuestion = (q: QuestionRecord) => {
    setEditingQuestion(q);
    setQType(q.questionType);
    setQTopic(q.topic);
    setQPrompt(q.prompt);
    setQCodeBlock(q.codeBlock ?? '');
    setQMediaUrl(q.mediaUrl ?? '');
    setQDifficulty(q.difficulty);
    setQMarks(String(q.marks));
    setQNegativeMarks(String(q.negativeMarks));
    setQShuffleOptions(q.shuffleOptions);
    setQMultiScoring(q.content.multiSelectScoring ?? 'exact_match');
    setQMaxLength(q.content.maxLength ? String(q.content.maxLength) : '');
    setQReferenceAnswer(q.correctAnswer.referenceAnswer ?? '');
    setQCaseSensitive(Boolean(q.correctAnswer.caseSensitive));
    setQGradingRubric(q.correctAnswer.gradingRubric ?? '');
    setQExplanation(q.explanation ?? '');
    setQStatus(q.status);
    setQOptions(
      q.options.length >= 2
        ? q.options.map((o) => ({ id: o.id, optionText: o.optionText, isCorrect: o.isCorrect }))
        : DEFAULT_OPTIONS.map((o) => ({ ...o }))
    );
    setQFormError(null);
    setQModalOpen(true);
  };

  const handleQuestionTypeChange = (nextType: QuestionType) => {
    setQType(nextType);
    if (nextType === 'mcq_single') {
      // Ensure exactly one option is marked correct
      setQOptions((prev) => {
        const firstCorrect = prev.findIndex((o) => o.isCorrect);
        const chosenIdx = firstCorrect >= 0 ? firstCorrect : 0;
        return prev.map((o, idx) => ({ ...o, isCorrect: idx === chosenIdx }));
      });
    }
  };

  const handleSetSingleCorrect = (targetIdx: number) => {
    setQOptions((prev) => prev.map((o, idx) => ({ ...o, isCorrect: idx === targetIdx })));
  };

  const handleToggleMultiCorrect = (targetIdx: number) => {
    setQOptions((prev) =>
      prev.map((o, idx) => (idx === targetIdx ? { ...o, isCorrect: !o.isCorrect } : o))
    );
  };

  const handleOptionTextChange = (targetIdx: number, text: string) => {
    setQOptions((prev) =>
      prev.map((o, idx) => (idx === targetIdx ? { ...o, optionText: text } : o))
    );
  };

  const handleAddOption = () => {
    if (qOptions.length >= 10) return;
    setQOptions((prev) => [...prev, { optionText: '', isCorrect: false }]);
  };

  const handleRemoveOption = (targetIdx: number) => {
    if (qOptions.length <= 2) return;
    setQOptions((prev) => {
      const next = prev.filter((_, idx) => idx !== targetIdx);
      if (qType === 'mcq_single' && !next.some((o) => o.isCorrect) && next[0]) {
        next[0] = { ...next[0], isCorrect: true };
      }
      return next;
    });
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBankId) return;
    setQFormError(null);

    const parsedMarks = Number(qMarks);
    const parsedNeg = Number(qNegativeMarks || '0');
    if (!Number.isFinite(parsedMarks) || parsedMarks <= 0) {
      setQFormError('Marks must be greater than zero.');
      return;
    }
    if (!Number.isFinite(parsedNeg) || parsedNeg < 0) {
      setQFormError('Negative marks cannot be negative.');
      return;
    }

    const isMcq = qType === 'mcq_single' || qType === 'mcq_multi';
    const parsedMaxLen = qMaxLength.trim() ? Number(qMaxLength.trim()) : null;

    const payload = {
      questionType: qType,
      topic: qTopic.trim(),
      prompt: qPrompt.trim(),
      codeBlock: qCodeBlock.trim() ? qCodeBlock : null,
      mediaUrl: qMediaUrl.trim() ? qMediaUrl.trim() : null,
      difficulty: qDifficulty,
      marks: parsedMarks,
      negativeMarks: parsedNeg,
      shuffleOptions: isMcq ? qShuffleOptions : false,
      multiSelectScoring: qType === 'mcq_multi' ? qMultiScoring : undefined,
      maxLength: !isMcq ? parsedMaxLen : null,
      referenceAnswer: qType === 'short_text' ? qReferenceAnswer.trim() || null : null,
      caseSensitive: qType === 'short_text' ? qCaseSensitive : false,
      gradingRubric: qType === 'long_text' ? qGradingRubric.trim() || null : null,
      explanation: qExplanation.trim() || null,
      status: qStatus,
      options: isMcq
        ? qOptions.map((o) => ({
            ...(o.id ? { id: o.id } : {}),
            optionText: o.optionText.trim(),
            isCorrect: o.isCorrect,
          }))
        : [],
    };

    setSavingQuestion(true);
    try {
      if (editingQuestion) {
        await apiFetch(`/api/admin/questions/${editingQuestion.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch(`/api/admin/question-banks/${selectedBankId}/questions`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setQModalOpen(false);
      await Promise.all([loadQuestions(selectedBankId), loadSubjectsAndBanks()]);
    } catch (err) {
      setQFormError(err instanceof Error ? err.message : 'Unable to save question.');
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleStatusChange = async (question: QuestionRecord, nextStatus: QuestionStatus) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/questions/${question.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      await Promise.all([loadQuestions(selectedBankId), loadSubjectsAndBanks()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update question status.');
    }
  };

  const handleDeleteQuestion = async () => {
    if (!deleteQTarget) return;
    setError(null);
    try {
      await apiFetch(`/api/admin/questions/${deleteQTarget.id}`, { method: 'DELETE' });
      setDeleteQTarget(null);
      await Promise.all([loadQuestions(selectedBankId), loadSubjectsAndBanks()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete question.');
      setDeleteQTarget(null);
    }
  };

  const openPreview = async (q: QuestionRecord) => {
    setPreviewQuestion(q);
    setStudentPreview(null);
    setShowStaffKey(false);
    setPreviewLoading(true);
    try {
      const res = await apiFetch<{ item: StudentQuestionPayload }>(
        `/api/admin/questions/${q.id}/student-preview`
      );
      setStudentPreview(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load student preview.');
      setPreviewQuestion(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const openBulkImportModal = () => {
    setBulkFormat('csv');
    setBulkContent('');
    setBulkDefaultStatus('published');
    setBulkError(null);
    setBulkResult(null);
    setBulkOpen(true);
  };

  const handleBulkFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('[') || text.trim().startsWith('{')) {
      setBulkFormat('json');
    } else {
      setBulkFormat('csv');
    }
    setBulkContent(text);
    setBulkError(null);
    setBulkResult(null);
  };

  const handleLoadSample = () => {
    setBulkError(null);
    setBulkResult(null);
    setBulkContent(bulkFormat === 'json' ? SAMPLE_JSON_QUESTIONS : SAMPLE_CSV_QUESTIONS);
  };

  const handleDownloadSampleCsv = () => {
    const blob = new Blob([SAMPLE_CSV_QUESTIONS], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'examlock-sample-questions.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleBulkImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBankId) return;
    setBulkError(null);
    setBulkResult(null);
    setBulkImporting(true);
    try {
      const res = await apiFetch<{ result: BulkQuestionImportResult }>(
        `/api/admin/question-banks/${selectedBankId}/questions/bulk-import`,
        {
          method: 'POST',
          body: JSON.stringify({
            format: bulkFormat,
            content: bulkContent,
            defaultStatus: bulkDefaultStatus,
          }),
        }
      );
      setBulkResult(res.result);
      await Promise.all([loadQuestions(selectedBankId), loadSubjectsAndBanks()]);
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Unable to import questions.');
    } finally {
      setBulkImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Question Banks</h1>
          <p className="mt-1 text-sm text-slate-600">
            Organize subject-linked question banks, configure objective & descriptive scoring, and verify student previews.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateBank}
          disabled={subjects.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>New question bank</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      {!loadingBanks && subjects.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">No academic subjects configured yet</p>
          <p className="text-sm text-slate-600">
            Create at least one subject under Batches & Subjects before adding a question bank.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Panel: Question Banks */}
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search question banks"
                  value={bankSearch}
                  onChange={(e) => setBankSearch(e.target.value)}
                  placeholder="Search banks or subjects..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>
              <select
                aria-label="Filter banks by subject"
                value={bankSubjectFilter}
                onChange={(e) => setBankSubjectFilter(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
              >
                <option value="all">All subjects</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code ? `${s.code} · ${s.name}` : s.name}
                  </option>
                ))}
              </select>
            </div>

            {loadingBanks && banks.length === 0 ? (
              <div className="p-4 space-y-3" aria-busy="true">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="h-16 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : banks.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-900">No question banks yet</p>
                <p className="text-xs text-slate-500">Create a question bank to begin authoring questions.</p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {banks.map((bank) => {
                  const selected = bank.id === selectedBankId;
                  return (
                    <li key={bank.id}>
                      <div
                        className={`p-4 transition-colors ${
                          selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedBankId(bank.id)}
                            className="flex-1 text-left cursor-pointer min-w-0"
                          >
                            <p
                              className={`text-sm font-semibold truncate ${
                                selected ? 'text-blue-900' : 'text-slate-900'
                              }`}
                            >
                              {bank.name}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-600 truncate">
                              {bank.subjectCode ? `${bank.subjectCode} · ` : ''}
                              {bank.subjectName}
                            </p>
                            <p className="mt-1.5 font-mono text-xs text-slate-500 tabular-nums">
                              {bank.publishedCount} published · {bank.draftCount} draft
                              {bank.archivedCount > 0 ? ` · ${bank.archivedCount} archived` : ''}
                            </p>
                          </button>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Edit ${bank.name}`}
                              onClick={() => openEditBank(bank)}
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-white rounded-md cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${bank.name}`}
                              onClick={() => setDeleteBankTarget(bank)}
                              className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-white rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right Panel: Selected Bank Questions */}
          <section className="lg:col-span-8 space-y-4">
            {!selectedBank ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-900">Select or create a question bank</p>
                <p className="text-sm text-slate-500">
                  Choose a question bank on the left to manage its questions, answer keys, and publishing status.
                </p>
              </div>
            ) : (
              <>
                <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-700">
                        {selectedBank.subjectCode ?? 'SUBJECT'}
                      </span>
                      <span>· {selectedBank.subjectName}</span>
                      <span className="font-mono tabular-nums">
                        · {selectedBank.totalQuestions} total questions
                      </span>
                    </div>
                    <h2 className="mt-1 font-display text-lg font-bold text-slate-900 truncate">
                      {selectedBank.name}
                    </h2>
                    {selectedBank.description && (
                      <p className="mt-1 text-sm text-slate-600">{selectedBank.description}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={openBulkImportModal}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                    >
                      <Upload className="w-4 h-4" aria-hidden="true" />
                      <span>Bulk import</span>
                    </button>
                    <button
                      type="button"
                      onClick={openCreateQuestion}
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                      <span>Add question</span>
                    </button>
                  </div>
                </div>

                {/* Question Filters */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
                  <div className="relative sm:col-span-2 xl:col-span-2">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="Search questions"
                      value={qSearch}
                      onChange={(e) => setQSearch(e.target.value)}
                      placeholder="Search prompt or topic..."
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                    />
                  </div>
                  <select
                    aria-label="Filter by question type"
                    value={qTypeFilter}
                    onChange={(e) => setQTypeFilter(e.target.value as QuestionType | 'all')}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    <option value="all">All types</option>
                    <option value="mcq_single">Single MCQ</option>
                    <option value="mcq_multi">Multi-select MCQ</option>
                    <option value="short_text">Short Text</option>
                    <option value="long_text">Long Descriptive</option>
                  </select>
                  <select
                    aria-label="Filter by difficulty"
                    value={qDifficultyFilter}
                    onChange={(e) => setQDifficultyFilter(e.target.value as QuestionDifficulty | 'all')}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    <option value="all">All difficulties</option>
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                  <select
                    aria-label="Filter by status"
                    value={qStatusFilter}
                    onChange={(e) => setQStatusFilter(e.target.value as QuestionStatus | 'all')}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    <option value="all">All statuses</option>
                    <option value="draft">Draft</option>
                    <option value="published">Published</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>

                {/* Questions List */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  {loadingQuestions && questions.length === 0 ? (
                    <div className="p-6 space-y-3" aria-busy="true">
                      {[0, 1, 2].map((idx) => (
                        <div key={idx} className="h-14 bg-slate-100 rounded animate-pulse" />
                      ))}
                    </div>
                  ) : questions.length === 0 ? (
                    <div className="p-10 text-center space-y-2">
                      <p className="text-sm font-semibold text-slate-900">No questions match this filter</p>
                      <p className="text-sm text-slate-500">
                        Add a multiple-choice or descriptive question to build this bank.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-200">
                      {questions.map((q) => {
                        const statusInfo = STATUS_STYLE[q.status];
                        return (
                          <li key={q.id} className="p-5 hover:bg-slate-50/60 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                              <div className="space-y-1.5 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                                  <span className={`font-semibold ${statusInfo.className}`}>
                                    {statusInfo.label}
                                  </span>
                                  <span className="font-medium text-slate-700">
                                    · {TYPE_LABELS[q.questionType]}
                                  </span>
                                  <span className="text-slate-600">
                                    · {DIFFICULTY_LABELS[q.difficulty]}
                                  </span>
                                  {q.topic && <span className="text-slate-600">· {q.topic}</span>}
                                  <span className="font-mono text-slate-700 tabular-nums">
                                    · {q.marks} {q.marks === 1 ? 'mark' : 'marks'}
                                    {q.negativeMarks > 0 ? ` (-${q.negativeMarks})` : ''}
                                  </span>
                                </div>
                                <p className="text-sm font-medium text-slate-900 whitespace-pre-line">
                                  {q.prompt}
                                </p>
                                {(q.questionType === 'mcq_single' || q.questionType === 'mcq_multi') && (
                                  <p className="text-xs text-slate-500">
                                    {q.options.length} options ·{' '}
                                    {q.shuffleOptions ? 'Shuffled per attempt' : 'Fixed order'}
                                    {q.questionType === 'mcq_multi'
                                      ? ` · ${
                                          q.content.multiSelectScoring === 'partial_credit'
                                            ? 'Partial credit'
                                            : 'Exact match'
                                        }`
                                      : ''}
                                  </p>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void openPreview(q)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Preview</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditQuestion(q)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Edit</span>
                                </button>
                                {q.status !== 'published' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(q, 'published')}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded-md cursor-pointer"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Publish</span>
                                  </button>
                                )}
                                {q.status !== 'archived' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(q, 'archived')}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                                  >
                                    <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Archive</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  aria-label={`Delete question`}
                                  onClick={() => setDeleteQTarget(q)}
                                  className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* Bank Create / Edit Modal */}
      {bankModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bank-modal-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="bank-modal-title" className="font-display text-lg font-bold text-slate-900">
              {editingBank ? 'Edit question bank' : 'Create question bank'}
            </h2>
            {bankFormError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {bankFormError}
              </div>
            )}
            <form onSubmit={handleSaveBank} className="space-y-3.5">
              <div>
                <label htmlFor="qb-name" className="block text-sm font-medium text-slate-700">
                  Bank name
                </label>
                <input
                  id="qb-name"
                  type="text"
                  required
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="Data Structures Midterm Bank"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="qb-subject" className="block text-sm font-medium text-slate-700">
                  Subject
                </label>
                <select
                  id="qb-subject"
                  required
                  value={bankSubjectId}
                  onChange={(e) => setBankSubjectId(e.target.value)}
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
                <label htmlFor="qb-desc" className="block text-sm font-medium text-slate-700">
                  Description (optional)
                </label>
                <textarea
                  id="qb-desc"
                  rows={3}
                  value={bankDescription}
                  onChange={(e) => setBankDescription(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="pt-2 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setBankModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingBank}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  {savingBank ? 'Saving...' : 'Save bank'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bank Delete Confirm */}
      {deleteBankTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Delete question bank?</h2>
            <p className="text-sm text-slate-600">
              This removes <strong>{deleteBankTarget.name}</strong> and its unused questions. Banks referenced by examinations cannot be deleted.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteBankTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteBank()}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 cursor-pointer"
              >
                Delete bank
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Question Create / Edit Modal */}
      {qModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="q-modal-title"
            className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 id="q-modal-title" className="font-display text-lg font-bold text-slate-900">
                {editingQuestion ? 'Edit question' : 'Add question'}
              </h2>
              <button
                type="button"
                onClick={() => setQModalOpen(false)}
                className="text-sm text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleSaveQuestion} className="overflow-y-auto p-6 space-y-4">
              {qFormError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                  {qFormError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="q-type" className="block text-xs font-semibold text-slate-700">
                    Question type
                  </label>
                  <select
                    id="q-type"
                    value={qType}
                    onChange={(e) => handleQuestionTypeChange(e.target.value as QuestionType)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="mcq_single">Single-answer MCQ</option>
                    <option value="mcq_multi">Multi-select MCQ</option>
                    <option value="short_text">Short text</option>
                    <option value="long_text">Long descriptive</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="q-diff" className="block text-xs font-semibold text-slate-700">
                    Difficulty
                  </label>
                  <select
                    id="q-diff"
                    value={qDifficulty}
                    onChange={(e) => setQDifficulty(e.target.value as QuestionDifficulty)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="q-status" className="block text-xs font-semibold text-slate-700">
                    Status
                  </label>
                  <select
                    id="q-status"
                    value={qStatus}
                    onChange={(e) => setQStatus(e.target.value as QuestionStatus)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="draft">Draft</option>
                    <option value="published">Published</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="q-topic" className="block text-xs font-semibold text-slate-700">
                    Topic
                  </label>
                  <input
                    id="q-topic"
                    type="text"
                    value={qTopic}
                    onChange={(e) => setQTopic(e.target.value)}
                    placeholder="Binary Trees"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="q-marks" className="block text-xs font-semibold text-slate-700">
                    Marks
                  </label>
                  <input
                    id="q-marks"
                    type="number"
                    step="0.5"
                    min="0.5"
                    required
                    value={qMarks}
                    onChange={(e) => setQMarks(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="q-neg-marks" className="block text-xs font-semibold text-slate-700">
                    Negative marks (wrong answer)
                  </label>
                  <input
                    id="q-neg-marks"
                    type="number"
                    step="0.25"
                    min="0"
                    value={qNegativeMarks}
                    onChange={(e) => setQNegativeMarks(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="q-prompt" className="block text-xs font-semibold text-slate-700">
                  Question prompt
                </label>
                <textarea
                  id="q-prompt"
                  rows={3}
                  required
                  value={qPrompt}
                  onChange={(e) => setQPrompt(e.target.value)}
                  placeholder="Enter the clear question statement..."
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="q-code" className="block text-xs font-semibold text-slate-700">
                    Code block (optional)
                  </label>
                  <textarea
                    id="q-code"
                    rows={3}
                    value={qCodeBlock}
                    onChange={(e) => setQCodeBlock(e.target.value)}
                    placeholder="Optional code or SQL snippet..."
                    className="mt-1 w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="q-media" className="block text-xs font-semibold text-slate-700">
                    Media image URL (optional, https:// or /)
                  </label>
                  <input
                    id="q-media"
                    type="text"
                    value={qMediaUrl}
                    onChange={(e) => setQMediaUrl(e.target.value)}
                    placeholder="https://example.edu/diagram.png"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* MCQ Section */}
              {(qType === 'mcq_single' || qType === 'mcq_multi') && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs font-semibold text-slate-800">
                      Answer Options ({qType === 'mcq_single' ? 'select 1 correct option' : 'select 1 or more correct options'})
                    </p>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={qShuffleOptions}
                        onChange={(e) => setQShuffleOptions(e.target.checked)}
                      />
                      <span>Shuffle options per student</span>
                    </label>
                  </div>

                  {qType === 'mcq_multi' && (
                    <div>
                      <label htmlFor="q-multi-rule" className="block text-xs font-medium text-slate-700">
                        Multi-select grading rule
                      </label>
                      <select
                        id="q-multi-rule"
                        value={qMultiScoring}
                        onChange={(e) => setQMultiScoring(e.target.value as MultiSelectScoring)}
                        className="mt-1 w-full sm:w-80 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="exact_match">Exact match (all correct, zero wrong)</option>
                        <option value="partial_credit">Partial credit (proportional scoring)</option>
                      </select>
                    </div>
                  )}

                  <div className="space-y-2">
                    {qOptions.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        {qType === 'mcq_single' ? (
                          <input
                            type="radio"
                            name="single-correct-option"
                            aria-label={`Mark option ${idx + 1} as correct`}
                            checked={opt.isCorrect}
                            onChange={() => handleSetSingleCorrect(idx)}
                            className="shrink-0 cursor-pointer"
                          />
                        ) : (
                          <input
                            type="checkbox"
                            aria-label={`Mark option ${idx + 1} as correct`}
                            checked={opt.isCorrect}
                            onChange={() => handleToggleMultiCorrect(idx)}
                            className="shrink-0 cursor-pointer"
                          />
                        )}
                        <input
                          type="text"
                          required
                          aria-label={`Option ${idx + 1} text`}
                          value={opt.optionText}
                          onChange={(e) => handleOptionTextChange(idx, e.target.value)}
                          placeholder={`Option ${idx + 1}`}
                          className="flex-1 px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveOption(idx)}
                          disabled={qOptions.length <= 2}
                          className="px-2 py-1 text-xs text-slate-600 hover:text-red-700 disabled:opacity-40 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>

                  {qOptions.length < 10 && (
                    <button
                      type="button"
                      onClick={handleAddOption}
                      className="text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                    >
                      + Add option
                    </button>
                  )}
                </div>
              )}

              {/* Short Text Section */}
              {qType === 'short_text' && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="q-ref-answer" className="block text-xs font-semibold text-slate-700">
                        Reference answer for graders (never sent to students)
                      </label>
                      <input
                        id="q-ref-answer"
                        type="text"
                        value={qReferenceAnswer}
                        onChange={(e) => setQReferenceAnswer(e.target.value)}
                        placeholder="O(log n)"
                        className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="q-max-len" className="block text-xs font-semibold text-slate-700">
                        Max character limit (optional)
                      </label>
                      <input
                        id="q-max-len"
                        type="number"
                        min="10"
                        max="50000"
                        value={qMaxLength}
                        onChange={(e) => setQMaxLength(e.target.value)}
                        placeholder="250"
                        className="mt-1 w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={qCaseSensitive}
                      onChange={(e) => setQCaseSensitive(e.target.checked)}
                    />
                    <span>Reference comparison is case-sensitive</span>
                  </label>
                </div>
              )}

              {/* Long Text Section */}
              {qType === 'long_text' && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                  <div>
                    <label htmlFor="q-rubric" className="block text-xs font-semibold text-slate-700">
                      Grading rubric for teachers (never sent to students)
                    </label>
                    <textarea
                      id="q-rubric"
                      rows={3}
                      value={qGradingRubric}
                      onChange={(e) => setQGradingRubric(e.target.value)}
                      placeholder="Award 2 marks for complexity derivation, 3 marks for edge-case analysis..."
                      className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="q-long-max-len" className="block text-xs font-semibold text-slate-700">
                      Max character limit (optional)
                    </label>
                    <input
                      id="q-long-max-len"
                      type="number"
                      min="10"
                      max="50000"
                      value={qMaxLength}
                      onChange={(e) => setQMaxLength(e.target.value)}
                      placeholder="4000"
                      className="mt-1 w-full sm:w-64 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="q-expl" className="block text-xs font-semibold text-slate-700">
                  Post-exam explanation (optional, hidden during active exam)
                </label>
                <textarea
                  id="q-expl"
                  rows={2}
                  value={qExplanation}
                  onChange={(e) => setQExplanation(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="pt-2 flex justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setQModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingQuestion}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  {savingQuestion ? 'Saving...' : 'Save question'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Question Delete Confirm */}
      {deleteQTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Delete question?</h2>
            <p className="text-sm text-slate-600">
              Questions already referenced by exam attempts cannot be deleted and should be archived instead.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteQTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteQuestion()}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Question Preview Modal */}
      {previewQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="preview-modal-title"
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 id="preview-modal-title" className="font-display text-lg font-bold text-slate-900">
                  Student Question Preview
                </h2>
                <p className="text-xs text-slate-500">
                  Rendered from server-side student projection (answer keys and explanations stripped)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQuestion(null)}
                className="text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
              {previewLoading || !studentPreview ? (
                <div className="h-32 bg-slate-100 rounded-lg animate-pulse" />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span>
                      {TYPE_LABELS[studentPreview.questionType]}
                      {studentPreview.topic ? ` · ${studentPreview.topic}` : ''}
                    </span>
                    <span className="font-mono font-semibold text-slate-800 tabular-nums">
                      {studentPreview.marks} {studentPreview.marks === 1 ? 'mark' : 'marks'}
                      {studentPreview.negativeMarks > 0
                        ? ` · -${studentPreview.negativeMarks} wrong`
                        : ''}
                    </span>
                  </div>

                  <p className="text-base font-medium text-slate-900 whitespace-pre-line">
                    {studentPreview.prompt}
                  </p>

                  {studentPreview.codeBlock && (
                    <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto">
                      <code>{studentPreview.codeBlock}</code>
                    </pre>
                  )}

                  {studentPreview.mediaUrl && (
                    <img
                      src={studentPreview.mediaUrl}
                      alt="Question reference visual"
                      className="max-h-64 rounded-lg border border-slate-200 object-contain"
                    />
                  )}

                  {(studentPreview.questionType === 'mcq_single' ||
                    studentPreview.questionType === 'mcq_multi') && (
                    <div className="space-y-2">
                      {studentPreview.options.map((opt) => {
                        const isMarkedCorrect =
                          showStaffKey &&
                          previewQuestion.options.some((o) => o.id === opt.id && o.isCorrect);
                        return (
                          <div
                            key={opt.id}
                            className={`flex items-center gap-3 p-3 rounded-lg border text-sm ${
                              isMarkedCorrect
                                ? 'border-emerald-600 bg-emerald-50/70 text-emerald-950'
                                : 'border-slate-200 bg-white text-slate-800'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`w-4 h-4 shrink-0 border border-slate-400 ${
                                studentPreview.questionType === 'mcq_single'
                                  ? 'rounded-full'
                                  : 'rounded'
                              }`}
                            />
                            <span className="flex-1">{opt.optionText}</span>
                            {isMarkedCorrect && (
                              <span className="text-xs font-semibold text-emerald-700">
                                Correct Key
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {studentPreview.questionType === 'short_text' && (
                    <input
                      type="text"
                      disabled
                      placeholder="Student enters short answer here..."
                      className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg"
                    />
                  )}

                  {studentPreview.questionType === 'long_text' && (
                    <textarea
                      rows={4}
                      disabled
                      placeholder="Student enters descriptive answer here..."
                      className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg"
                    />
                  )}

                  <div className="pt-4 border-t border-slate-200 space-y-3">
                    <button
                      type="button"
                      onClick={() => setShowStaffKey((v) => !v)}
                      className="text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                    >
                      {showStaffKey ? 'Hide staff answer key' : 'Reveal staff answer key & explanation'}
                    </button>

                    {showStaffKey && (
                      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2 text-slate-700">
                        {previewQuestion.correctAnswer.referenceAnswer && (
                          <p>
                            <strong>Reference answer:</strong> {previewQuestion.correctAnswer.referenceAnswer}
                          </p>
                        )}
                        {previewQuestion.correctAnswer.gradingRubric && (
                          <p>
                            <strong>Grading rubric:</strong> {previewQuestion.correctAnswer.gradingRubric}
                          </p>
                        )}
                        {previewQuestion.explanation && (
                          <p>
                            <strong>Post-exam explanation:</strong> {previewQuestion.explanation}
                          </p>
                        )}
                        {!previewQuestion.correctAnswer.referenceAnswer &&
                          !previewQuestion.correctAnswer.gradingRubric &&
                          !previewQuestion.explanation && (
                            <p>Correct options are highlighted above.</p>
                          )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {bulkOpen && selectedBank && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 overflow-y-auto">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-import-title"
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl p-6 space-y-4 my-8"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="bulk-import-title" className="font-display text-lg font-bold text-slate-900">
                  Bulk Import Questions into {selectedBank.name}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload a CSV or JSON file, or paste multiple questions with options and correct answers at once.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer"
                >
                  Load sample
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSampleCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sample CSV</span>
                </button>
              </div>
            </div>

            {bulkError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {bulkError}
              </div>
            )}

            {bulkResult && (
              <div role="status" className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm space-y-2">
                <p className="font-semibold text-slate-900">
                  Imported {bulkResult.importedCount} of {bulkResult.totalRows} questions ({bulkResult.skippedCount} skipped)
                </p>
                {bulkResult.errors.length > 0 && (
                  <ul className="max-h-36 overflow-y-auto text-xs text-red-700 space-y-1">
                    {bulkResult.errors.map((err, idx) => (
                      <li key={idx}>
                        Row {err.row} ({err.promptPreview}): {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <form onSubmit={handleBulkImportSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bulk-format" className="block text-sm font-medium text-slate-700">
                    Format
                  </label>
                  <select
                    id="bulk-format"
                    value={bulkFormat}
                    onChange={(e) => {
                      setBulkFormat(e.target.value as 'csv' | 'json');
                      setBulkError(null);
                      setBulkResult(null);
                    }}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    <option value="csv">CSV (Excel / Google Sheets compatible)</option>
                    <option value="json">JSON (Array of question objects)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="bulk-default-status" className="block text-sm font-medium text-slate-700">
                    Default status (when omitted per row)
                  </label>
                  <select
                    id="bulk-default-status"
                    value={bulkDefaultStatus}
                    onChange={(e) => setBulkDefaultStatus(e.target.value as QuestionStatus)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  >
                    <option value="published">Published (ready for exams)</option>
                    <option value="draft">Draft (review first)</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="bulk-q-file" className="block text-sm font-medium text-slate-700">
                  Upload .csv or .json file (or paste directly below)
                </label>
                <input
                  id="bulk-q-file"
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  onChange={handleBulkFileChange}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-slate-300 file:bg-white file:text-xs file:font-semibold file:text-slate-700 hover:file:bg-slate-50"
                />
              </div>

              <div>
                <label htmlFor="bulk-q-content" className="block text-sm font-medium text-slate-700">
                  {bulkFormat === 'csv' ? 'CSV question rows' : 'JSON question array'}
                </label>
                <textarea
                  id="bulk-q-content"
                  rows={8}
                  required
                  value={bulkContent}
                  onChange={(e) => setBulkContent(e.target.value)}
                  placeholder={
                    bulkFormat === 'csv'
                      ? 'question_type,prompt,marks,option_1,option_2,option_3,option_4,correct_options\nmcq_single,"What is 2+2?",1,3,4,5,6,2'
                      : '[\n  {\n    "questionType": "mcq_single",\n    "prompt": "What is 2+2?",\n    "marks": 1,\n    "options": [\n      { "optionText": "3", "isCorrect": false },\n      { "optionText": "4", "isCorrect": true }\n    ]\n  }\n]'
                  }
                  className="mt-1 w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
                <p className="mt-1.5 text-xs text-slate-500">
                  {bulkFormat === 'csv'
                    ? 'CSV columns: prompt (required), question_type (mcq_single, mcq_multi, short_text, long_text), marks, option_1..option_10, correct_options (e.g. 1 or "1,3" or "A,C"), difficulty, topic, status, negative_marks, explanation, reference_answer, grading_rubric.'
                    : 'Provide a JSON array of objects using questionType, prompt, marks, options ([{ optionText, isCorrect }]), difficulty, topic, and status.'}
                </p>
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setBulkOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={bulkImporting || !bulkContent.trim()}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {bulkImporting ? 'Importing...' : 'Import questions'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
