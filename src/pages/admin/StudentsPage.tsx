import React, { useCallback, useEffect, useState } from 'react';
import { FileUp, KeyRound, Plus, Search, UserCheck, UserX } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type { BatchRecord, ClassRecord, CsvImportResult, StudentRecord } from '../../shared/types';

export function StudentsPage() {
  const { apiFetch } = useAuth();
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [batchFilter, setBatchFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Create / Edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<StudentRecord | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [studentNumber, setStudentNumber] = useState('');
  const [password, setPassword] = useState('');
  const [batchId, setBatchId] = useState('');
  const [classId, setClassId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // CSV Import modal
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [defaultCsvPassword, setDefaultCsvPassword] = useState('');
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  // Password Reset modal
  const [resetTarget, setResetTarget] = useState<StudentRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSuccess, setResetSuccess] = useState<string | null>(null);

  // Deactivate/Reactivate confirmation modal
  const [toggleTarget, setToggleTarget] = useState<StudentRecord | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (batchFilter !== 'all') qs.set('batchId', batchFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);

      const [studentsRes, batchesRes, classesRes] = await Promise.all([
        apiFetch<{ items: StudentRecord[] }>(`/api/admin/students?${qs.toString()}`),
        apiFetch<{ items: BatchRecord[] }>('/api/admin/batches'),
        apiFetch<{ items: ClassRecord[] }>('/api/admin/classes'),
      ]);
      setStudents(studentsRes.items);
      setBatches(batchesRes.items);
      setClasses(classesRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load students.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, search, batchFilter, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreateModal = () => {
    setEditing(null);
    setFullName('');
    setEmail('');
    setStudentNumber('');
    setPassword('');
    setBatchId(batches[0]?.id ?? '');
    setClassId('');
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (student: StudentRecord) => {
    setEditing(student);
    setFullName(student.fullName);
    setEmail(student.email);
    setStudentNumber(student.studentNumber);
    setPassword('');
    setBatchId(student.batchId ?? '');
    setClassId(student.classId ?? '');
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      if (editing) {
        await apiFetch(`/api/admin/students/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName,
            email,
            studentNumber,
            batchId: batchId || null,
            classId: classId || null,
          }),
        });
      } else {
        await apiFetch('/api/admin/students', {
          method: 'POST',
          body: JSON.stringify({
            fullName,
            email,
            studentNumber,
            password,
            batchId: batchId || null,
            classId: classId || null,
          }),
        });
      }
      setFormOpen(false);
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save student.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmToggleActive = async () => {
    if (!toggleTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/admin/students/${toggleTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !toggleTarget.isActive }),
      });
      setToggleTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update student status.');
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
      await apiFetch(`/api/admin/students/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      setResetSuccess(`Password updated for ${resetTarget.fullName}. Active sessions were signed out.`);
      setNewPassword('');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSaving(false);
    }
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const handleCsvImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setCsvError(null);
    setCsvResult(null);
    setImporting(true);
    try {
      const result = await apiFetch<CsvImportResult>('/api/admin/students/import-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText, defaultPassword: defaultCsvPassword }),
      });
      setCsvResult(result);
      if (result.importedCount > 0) {
        await loadData();
      }
    } catch (err) {
      setCsvError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Students</h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage enrolled student accounts, batch assignments, and bulk CSV imports.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              setCsvText('');
              setDefaultCsvPassword('');
              setCsvResult(null);
              setCsvError(null);
              setCsvOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileUp className="w-4 h-4" aria-hidden="true" />
            <span>Import CSV</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Add student</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search students"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, email, or student ID..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
          />
        </div>

        <select
          aria-label="Filter by batch"
          value={batchFilter}
          onChange={(e) => setBatchFilter(e.target.value)}
          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
        >
          <option value="all">All batches</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by account status"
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

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && students.length === 0 ? (
          <div className="p-6 space-y-3" aria-busy="true">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : students.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">No students found</p>
            <p className="text-sm text-slate-500">
              Add a student individually or import a roster CSV to get started.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Student ID</th>
                  <th className="py-3 px-4">Name & Email</th>
                  <th className="py-3 px-4">Batch / Class</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {students.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono text-xs font-medium text-slate-800 tabular-nums whitespace-nowrap">
                      {s.studentNumber}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">{s.fullName}</p>
                      <p className="text-xs text-slate-500">{s.email}</p>
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      <span>{s.batchName ?? 'Unassigned'}</span>
                      {s.className && <span className="text-slate-400"> · {s.className}</span>}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`text-xs font-semibold ${
                          s.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {s.isActive ? 'Active' : 'Deactivated'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(s)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Reset password for ${s.fullName}`}
                          onClick={() => {
                            setResetTarget(s);
                            setNewPassword('');
                            setResetError(null);
                            setResetSuccess(null);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Reset</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setToggleTarget(s)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                            s.isActive
                              ? 'text-red-700 hover:bg-red-50'
                              : 'text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {s.isActive ? (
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

      {/* Add / Edit Student Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="student-modal-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="student-modal-title" className="font-display text-lg font-bold text-slate-900">
              {editing ? 'Edit student' : 'Add student'}
            </h2>

            {formError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveStudent} className="space-y-3.5">
              <div>
                <label htmlFor="stu-name" className="block text-sm font-medium text-slate-700">
                  Full name
                </label>
                <input
                  id="stu-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>
              <div>
                <label htmlFor="stu-email" className="block text-sm font-medium text-slate-700">
                  Email address
                </label>
                <input
                  id="stu-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>
              <div>
                <label htmlFor="stu-number" className="block text-sm font-medium text-slate-700">
                  Student ID / Roll number
                </label>
                <input
                  id="stu-number"
                  type="text"
                  required
                  value={studentNumber}
                  onChange={(e) => setStudentNumber(e.target.value)}
                  placeholder="STU-2026-042"
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="stu-batch" className="block text-sm font-medium text-slate-700">
                    Batch
                  </label>
                  <select
                    id="stu-batch"
                    value={batchId}
                    onChange={(e) => setBatchId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="">Unassigned</option>
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="stu-class" className="block text-sm font-medium text-slate-700">
                    Class
                  </label>
                  <select
                    id="stu-class"
                    value={classId}
                    onChange={(e) => setClassId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="">Unassigned</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!editing && (
                <div>
                  <label htmlFor="stu-password" className="block text-sm font-medium text-slate-700">
                    Initial password (min 8 chars)
                  </label>
                  <input
                    id="stu-password"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-3">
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
                  {saving ? 'Saving...' : editing ? 'Save changes' : 'Create student'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {csvOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="csv-modal-title"
            className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h2 id="csv-modal-title" className="font-display text-lg font-bold text-slate-900">
              Bulk import students via CSV
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Required headers: <span className="font-mono">full_name,email,student_number</span>. Optional:{' '}
              <span className="font-mono">batch,class,password</span>. Duplicate emails or student IDs are skipped safely.
            </p>

            {csvError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {csvError}
              </div>
            )}

            {csvResult && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-sm space-y-2">
                <p className="font-semibold text-slate-900">
                  Imported {csvResult.importedCount} of {csvResult.totalRows} rows ({csvResult.skippedCount} skipped)
                </p>
                {csvResult.errors.length > 0 && (
                  <ul className="max-h-36 overflow-y-auto text-xs text-red-700 space-y-1">
                    {csvResult.errors.map((err, idx) => (
                      <li key={idx}>
                        Row {err.row} ({err.identifier}): {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <form onSubmit={handleCsvImport} className="space-y-4">
              <div>
                <label htmlFor="csv-file" className="block text-sm font-medium text-slate-700">
                  Upload .csv file (or paste below)
                </label>
                <input
                  id="csv-file"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileChange}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-slate-300 file:bg-white file:text-xs file:font-semibold file:text-slate-700 hover:file:bg-slate-50"
                />
              </div>

              <div>
                <label htmlFor="csv-text" className="block text-sm font-medium text-slate-700">
                  CSV content
                </label>
                <textarea
                  id="csv-text"
                  rows={6}
                  required
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={'full_name,email,student_number,batch,class\nSara Ahmed,sara@inst.edu,STU-2026-010,Batch 2026-A,CS-101'}
                  className="mt-1 w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>

              <div>
                <label htmlFor="csv-default-pw" className="block text-sm font-medium text-slate-700">
                  Default initial password for rows without a password column (min 8 chars)
                </label>
                <input
                  id="csv-default-pw"
                  type="password"
                  required
                  minLength={8}
                  value={defaultCsvPassword}
                  onChange={(e) => setDefaultCsvPassword(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCsvOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {importing ? 'Importing...' : 'Run CSV import'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-pw-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="reset-pw-title" className="font-display text-lg font-bold text-slate-900">
              Reset access for {resetTarget.fullName}
            </h2>
            <p className="text-xs text-slate-600">
              Setting a new password signs out any existing sessions for this student.
            </p>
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
                <label htmlFor="reset-new-pw" className="block text-sm font-medium text-slate-700">
                  New password (min 8 chars)
                </label>
                <input
                  id="reset-new-pw"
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
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Updating...' : 'Set new password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Deactivate/Activate */}
      {toggleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="toggle-student-title"
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h2 id="toggle-student-title" className="font-display text-lg font-bold text-slate-900">
              {toggleTarget.isActive ? 'Deactivate student account?' : 'Reactivate student account?'}
            </h2>
            <p className="text-sm text-slate-600">
              {toggleTarget.isActive
                ? `${toggleTarget.fullName} (${toggleTarget.studentNumber}) will be signed out immediately and blocked from logging in.`
                : `${toggleTarget.fullName} (${toggleTarget.studentNumber}) will regain access to ExamLock.`}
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
                onClick={() => void handleConfirmToggleActive()}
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
