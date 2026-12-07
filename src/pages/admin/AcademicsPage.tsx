import React, { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type { BatchRecord, ClassRecord, SubjectRecord } from '../../shared/types';

type Tab = 'batches' | 'classes' | 'subjects';

export function AcademicsPage() {
  const { apiFetch } = useAuth();
  const [tab, setTab] = useState<Tab>('batches');
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [b, c, s] = await Promise.all([
        apiFetch<{ items: BatchRecord[] }>('/api/admin/batches'),
        apiFetch<{ items: ClassRecord[] }>('/api/admin/classes'),
        apiFetch<{ items: SubjectRecord[] }>('/api/admin/subjects'),
      ]);
      setBatches(b.items);
      setClasses(c.items);
      setSubjects(s.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load academic structure.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openCreate = () => {
    setEditId(null);
    setName('');
    setCode('');
    setDescription('');
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (item: { id: string; name: string; description: string; code?: string | null }) => {
    setEditId(item.id);
    setName(item.name);
    setCode(item.code ?? '');
    setDescription(item.description);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const endpointBase = `/api/admin/${tab}`;
      const body =
        tab === 'subjects'
          ? { name, code: code.trim() || null, description }
          : { name, description };

      if (editId) {
        await apiFetch(`${endpointBase}/${editId}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
      } else {
        await apiFetch(endpointBase, {
          method: 'POST',
          body: JSON.stringify(body),
        });
      }
      setModalOpen(false);
      await loadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save record.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (type: 'batches' | 'classes', id: string, current: boolean) => {
    try {
      await apiFetch(`/api/admin/${type}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !current }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update status.');
    }
  };

  const singularLabel = tab === 'batches' ? 'batch' : tab === 'classes' ? 'class' : 'subject';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Batches, Classes & Subjects</h1>
          <p className="mt-1 text-sm text-slate-600">
            Organize student cohorts and academic subjects for question banks and exams.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Add {singularLabel}</span>
        </button>
      </div>

      {/* Segmented Tab Control */}
      <div role="tablist" aria-label="Academic categories" className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
        {(['batches', 'classes', 'subjects'] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors capitalize cursor-pointer whitespace-nowrap ${
              tab === t ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3" aria-busy="true">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : tab === 'batches' ? (
          batches.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No batches created yet.</div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Batch Name</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Students</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {batches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-medium text-slate-900">{b.name}</td>
                    <td className="py-3 px-4 text-slate-600">{b.description || '—'}</td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">{b.studentCount}</td>
                    <td className="py-3 px-4">
                      <span className={`text-xs font-semibold ${b.isActive ? 'text-emerald-700' : 'text-slate-500'}`}>
                        {b.isActive ? 'Active' : 'Archived'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => openEdit(b)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive('batches', b.id, b.isActive)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        {b.isActive ? 'Archive' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : tab === 'classes' ? (
          classes.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No classes created yet.</div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Class Name</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Students</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {classes.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-medium text-slate-900">{c.name}</td>
                    <td className="py-3 px-4 text-slate-600">{c.description || '—'}</td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">{c.studentCount}</td>
                    <td className="py-3 px-4">
                      <span className={`text-xs font-semibold ${c.isActive ? 'text-emerald-700' : 'text-slate-500'}`}>
                        {c.isActive ? 'Active' : 'Archived'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => openEdit(c)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive('classes', c.id, c.isActive)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        {c.isActive ? 'Archive' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : subjects.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">No subjects created yet.</div>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Code</th>
                <th className="py-3 px-4">Subject Name</th>
                <th className="py-3 px-4">Description</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {subjects.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono text-xs font-medium text-slate-700">{s.code ?? '—'}</td>
                  <td className="py-3 px-4 font-medium text-slate-900">{s.name}</td>
                  <td className="py-3 px-4 text-slate-600">{s.description || '—'}</td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => openEdit(s)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                    >
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="academic-modal-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="academic-modal-title" className="font-display text-lg font-bold text-slate-900 capitalize">
              {editId ? `Edit ${singularLabel}` : `Add ${singularLabel}`}
            </h2>
            {formError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {formError}
              </div>
            )}
            <form onSubmit={handleSave} className="space-y-3.5">
              <div>
                <label htmlFor="acad-name" className="block text-sm font-medium text-slate-700">
                  Name
                </label>
                <input
                  id="acad-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              {tab === 'subjects' && (
                <div>
                  <label htmlFor="acad-code" className="block text-sm font-medium text-slate-700">
                    Subject code (optional)
                  </label>
                  <input
                    id="acad-code"
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="CS201"
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <div>
                <label htmlFor="acad-desc" className="block text-sm font-medium text-slate-700">
                  Description (optional)
                </label>
                <textarea
                  id="acad-desc"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="pt-2 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
