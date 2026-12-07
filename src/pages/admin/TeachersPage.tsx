import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Search, UserCheck, UserX } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type { TeacherRecord } from '../../shared/types';

export function TeachersPage() {
  const { apiFetch } = useAuth();
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TeacherRecord | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [employeeNumber, setEmployeeNumber] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [resetTarget, setResetTarget] = useState<TeacherRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSuccess, setResetSuccess] = useState<string | null>(null);

  const [toggleTarget, setToggleTarget] = useState<TeacherRecord | null>(null);

  const loadTeachers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      const res = await apiFetch<{ items: TeacherRecord[] }>(`/api/admin/teachers?${qs.toString()}`);
      setTeachers(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load teachers.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, search, statusFilter]);

  useEffect(() => {
    void loadTeachers();
  }, [loadTeachers]);

  const openCreateModal = () => {
    setEditing(null);
    setFullName('');
    setEmail('');
    setEmployeeNumber('');
    setPassword('');
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (t: TeacherRecord) => {
    setEditing(t);
    setFullName(t.fullName);
    setEmail(t.email);
    setEmployeeNumber(t.employeeNumber ?? '');
    setPassword('');
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      if (editing) {
        await apiFetch(`/api/admin/teachers/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName,
            email,
            employeeNumber: employeeNumber.trim() || null,
          }),
        });
      } else {
        await apiFetch('/api/admin/teachers', {
          method: 'POST',
          body: JSON.stringify({
            fullName,
            email,
            employeeNumber: employeeNumber.trim() || null,
            password,
          }),
        });
      }
      setFormOpen(false);
      await loadTeachers();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save teacher.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmToggle = async () => {
    if (!toggleTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/admin/teachers/${toggleTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !toggleTarget.isActive }),
      });
      setToggleTarget(null);
      await loadTeachers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update teacher status.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    setResetSuccess(null);
    setSaving(true);
    try {
      await apiFetch(`/api/admin/teachers/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      setResetSuccess(`Password updated for ${resetTarget.fullName}.`);
      setNewPassword('');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Teachers & Invigilators</h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage faculty invigilator accounts and examination access.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Add teacher</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search teachers"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, email, or employee ID..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
          />
        </div>
        <select
          aria-label="Filter teachers by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
        >
          <option value="all">All statuses</option>
          <option value="active">Active accounts</option>
          <option value="inactive">Deactivated accounts</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && teachers.length === 0 ? (
          <div className="p-6 space-y-3" aria-busy="true">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : teachers.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">No teachers found</p>
            <p className="text-sm text-slate-500">Add a teacher account to assign invigilators to exams.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Staff ID</th>
                  <th className="py-3 px-4">Name & Email</th>
                  <th className="py-3 px-4">Assigned Exams</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {teachers.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">
                      {t.employeeNumber ?? '—'}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">{t.fullName}</p>
                      <p className="text-xs text-slate-500">{t.email}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">
                      {t.assignedExamCount}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-semibold ${
                          t.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {t.isActive ? 'Active' : 'Deactivated'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(t)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(t);
                            setNewPassword('');
                            setResetError(null);
                            setResetSuccess(null);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Reset</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setToggleTarget(t)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                            t.isActive
                              ? 'text-red-700 hover:bg-red-50'
                              : 'text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {t.isActive ? (
                            <>
                              <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Deactivate</span>
                            </>
                          ) : (
                            <>
                              <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Activate</span>
                            </>
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="teacher-modal-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="teacher-modal-title" className="font-display text-lg font-bold text-slate-900">
              {editing ? 'Edit teacher' : 'Add teacher'}
            </h2>
            {formError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {formError}
              </div>
            )}
            <form onSubmit={handleSaveTeacher} className="space-y-3.5">
              <div>
                <label htmlFor="tch-name" className="block text-sm font-medium text-slate-700">
                  Full name
                </label>
                <input
                  id="tch-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="tch-email" className="block text-sm font-medium text-slate-700">
                  Email address
                </label>
                <input
                  id="tch-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="tch-emp" className="block text-sm font-medium text-slate-700">
                  Employee / staff number (optional)
                </label>
                <input
                  id="tch-emp"
                  type="text"
                  value={employeeNumber}
                  onChange={(e) => setEmployeeNumber(e.target.value)}
                  placeholder="EMP-1002"
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              {!editing && (
                <div>
                  <label htmlFor="tch-pw" className="block text-sm font-medium text-slate-700">
                    Initial password (min 8 chars)
                  </label>
                  <input
                    id="tch-pw"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <div className="pt-2 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Saving...' : editing ? 'Save changes' : 'Create teacher'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-teacher-pw"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="reset-teacher-pw" className="font-display text-lg font-bold text-slate-900">
              Reset access for {resetTarget.fullName}
            </h2>
            {resetError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {resetError}
              </div>
            )}
            {resetSuccess && (
              <div role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                {resetSuccess}
              </div>
            )}
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div>
                <label htmlFor="tch-new-pw" className="block text-sm font-medium text-slate-700">
                  New password (min 8 chars)
                </label>
                <input
                  id="tch-new-pw"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  {saving ? 'Updating...' : 'Set new password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toggleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="toggle-teacher-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="toggle-teacher-title" className="font-display text-lg font-bold text-slate-900">
              {toggleTarget.isActive ? 'Deactivate teacher account?' : 'Reactivate teacher account?'}
            </h2>
            <p className="text-sm text-slate-600">
              {toggleTarget.isActive
                ? `${toggleTarget.fullName} will be signed out and unable to scan QR codes or view sessions.`
                : `${toggleTarget.fullName} will regain invigilator access.`}
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setToggleTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmToggle()}
                className={`px-4 py-2 text-sm font-semibold text-white rounded-lg cursor-pointer ${
                  toggleTarget.isActive ? 'bg-red-700 hover:bg-red-800' : 'bg-blue-900 hover:bg-blue-800'
                }`}
              >
                {toggleTarget.isActive ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
