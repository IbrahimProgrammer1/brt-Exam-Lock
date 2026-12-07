import { useEffect, useState } from 'react';
import { DescriptiveGradingPanel } from '../../components/DescriptiveGradingPanel';
import { useAuth } from '../../context/AuthContext';
import type { TeacherAssignedExamRecord } from '../../shared/types';

export function GradingQueueView({ initialExamId }: { initialExamId?: string }) {
  const { apiFetch } = useAuth();
  const [exams, setExams] = useState<TeacherAssignedExamRecord[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>(initialExamId || 'all');
  const [loadingExams, setLoadingExams] = useState(true);
  const [examsError, setExamsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingExams(true);
    setExamsError(null);
    apiFetch<{ items: TeacherAssignedExamRecord[] }>('/api/teacher/exams')
      .then((res) => {
        if (!active) return;
        setExams(res.items);
        if (initialExamId && res.items.some((e) => e.id === initialExamId)) {
          setSelectedExamId(initialExamId);
        }
      })
      .catch((err) => {
        if (active) {
          setExamsError(
            err instanceof Error ? err.message : 'Unable to load assigned examinations.'
          );
        }
      })
      .finally(() => {
        if (active) setLoadingExams(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch, initialExamId]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">
          Descriptive Grading Queue
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Evaluate short-text and long-text responses for your assigned examinations and update final scores.
        </p>
      </div>

      {examsError && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {examsError}
        </div>
      )}

      {loadingExams && exams.length === 0 ? (
        <div className="h-32 bg-white border border-slate-200 rounded-xl animate-pulse" />
      ) : exams.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
          You have no assigned examinations yet. Once an administrator assigns an examination to your account, descriptive submissions will appear here for grading.
        </div>
      ) : (
        <DescriptiveGradingPanel
          apiBase="/api/teacher"
          exams={exams.map((e) => ({
            id: e.id,
            title: e.title,
            subjectCode: e.subjectCode,
          }))}
          selectedExamId={selectedExamId}
          onExamChange={setSelectedExamId}
        />
      )}
    </div>
  );
}
