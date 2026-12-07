import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../shared/types';

function defaultHomeForRole(role: UserRole): string {
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'teacher') return '/teacher/dashboard';
  return '/student/dashboard';
}

export function LoginPage({ onSuccessNavigate }: { onSuccessNavigate: (path: string) => void }) {
  const { authStatus, loadingStatus, statusError, refreshAuthStatus, login, bootstrapAdmin } = useAuth();

  // Sign-in state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run setup state
  const [fullName, setFullName] = useState('');
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');
  const [createSampleAccounts, setCreateSampleAccounts] = useState(true);
  const [samplePassword, setSamplePassword] = useState('');

  // Forgot password view state
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const user = await login(email, password);
      onSuccessNavigate(defaultHomeForRole(user.role));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const user = await bootstrapAdmin({
        fullName,
        email,
        password,
        bootstrapPasscode: bootstrapPasscode || undefined,
        createSampleAccounts,
        samplePassword: createSampleAccounts && samplePassword.trim() ? samplePassword : undefined,
      });
      onSuccessNavigate(defaultHomeForRole(user.role));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize administrator.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setForgotMessage(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: forgotEmail }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to process reset request.');
      }
      setForgotMessage(
        data.message ||
          'If an active account matches that email, the request has been logged for your institution administrator.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process reset request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-between">
      <header className="bg-white border-b border-slate-200 px-6 h-14 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          ExamLock
        </span>
        <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
          Supervised Examination Portal
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          {loadingStatus && (
            <div className="space-y-4" aria-busy="true">
              <div className="h-6 w-48 bg-slate-200 rounded animate-pulse" />
              <div className="h-4 w-64 bg-slate-100 rounded animate-pulse" />
              <div className="h-10 w-full bg-slate-100 rounded animate-pulse" />
              <div className="h-10 w-full bg-slate-100 rounded animate-pulse" />
            </div>
          )}

          {!loadingStatus && statusError && (
            <div className="space-y-4">
              <h1 className="font-display text-xl font-semibold text-slate-900">
                Connection unavailable
              </h1>
              <p className="text-sm text-red-700">{statusError}</p>
              <button
                type="button"
                onClick={() => void refreshAuthStatus()}
                className="w-full py-2.5 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 cursor-pointer"
              >
                Retry connection
              </button>
            </div>
          )}

          {!loadingStatus && !statusError && authStatus && !authStatus.initialized && (
            <div>
              <div className="flex items-center gap-2 text-blue-900 mb-2">
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                <span className="text-xs font-semibold tracking-wide">Initial Institution Setup</span>
              </div>
              <h1 className="font-display text-2xl font-bold text-slate-900 text-balance">
                Create primary administrator account
              </h1>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                No administrator has been configured yet. Claim this one-time setup to initialize ExamLock.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
                >
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handleBootstrapSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="setup-name" className="block text-sm font-medium text-slate-700">
                    Administrator full name
                  </label>
                  <input
                    id="setup-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Dr. Tariq Mahmood"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>

                <div>
                  <label htmlFor="setup-email" className="block text-sm font-medium text-slate-700">
                    Administrator email
                  </label>
                  <input
                    id="setup-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@institution.edu"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>

                <div>
                  <label htmlFor="setup-password" className="block text-sm font-medium text-slate-700">
                    Administrator password
                  </label>
                  <input
                    id="setup-password"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>

                {authStatus.requiresBootstrapPasscode && (
                  <div>
                    <label htmlFor="setup-passcode" className="block text-sm font-medium text-slate-700">
                      Bootstrap passcode
                    </label>
                    <input
                      id="setup-passcode"
                      type="password"
                      required
                      value={bootstrapPasscode}
                      onChange={(e) => setBootstrapPasscode(e.target.value)}
                      placeholder="Configured server passcode"
                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                    />
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 space-y-3">
                  <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createSampleAccounts}
                      onChange={(e) => setCreateSampleAccounts(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-900 focus:ring-blue-800"
                    />
                    <span>
                      Also create pilot Teacher (<span className="font-mono text-xs">teacher@examlock.local</span>)
                      and Student (<span className="font-mono text-xs">student@examlock.local</span>) accounts
                    </span>
                  </label>

                  {createSampleAccounts && (
                    <div>
                      <label htmlFor="sample-password" className="block text-xs font-medium text-slate-600">
                        Password for pilot teacher/student accounts (leave blank to match admin password)
                      </label>
                      <input
                        id="sample-password"
                        type="password"
                        minLength={8}
                        value={samplePassword}
                        onChange={(e) => setSamplePassword(e.target.value)}
                        placeholder="Optional separate password (min 8 chars)"
                        className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-blue-900 cursor-pointer"
                >
                  {submitting ? 'Initializing ExamLock...' : 'Complete initial setup'}
                </button>
              </form>
            </div>
          )}

          {!loadingStatus && !statusError && authStatus?.initialized && mode === 'login' && (
            <div>
              <div className="flex items-center gap-2 text-slate-600 mb-2">
                <Lock className="w-4 h-4" aria-hidden="true" />
                <span className="text-xs font-medium">Role-protected institutional sign-in</span>
              </div>
              <h1 className="font-display text-2xl font-bold text-slate-900">Sign in to ExamLock</h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Use your student, teacher, or administrator credentials.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
                >
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-sm font-medium text-slate-700">
                    Email address
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@institution.edu"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setForgotMessage(null);
                        setMode('forgot');
                      }}
                      className="text-xs font-medium text-blue-900 hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative mt-1.5">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full px-3.5 py-2.5 pr-11 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-blue-900 cursor-pointer"
                >
                  {submitting ? 'Signing in...' : 'Sign in'}
                </button>
              </form>
            </div>
          )}

          {!loadingStatus && !statusError && authStatus?.initialized && mode === 'forgot' && (
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-900">Request password reset</h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Submit your registered institutional email to log a password reset request for your administrator.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
                >
                  {errorMsg}
                </div>
              )}

              {forgotMessage && (
                <div
                  role="status"
                  className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900"
                >
                  {forgotMessage}
                </div>
              )}

              <form onSubmit={handleForgotSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="forgot-email" className="block text-sm font-medium text-slate-700">
                    Registered email address
                  </label>
                  <input
                    id="forgot-email"
                    type="email"
                    required
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="name@institution.edu"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-blue-900 text-white text-sm font-semibold rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Submitting request...' : 'Submit reset request'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setMode('login');
                  }}
                  className="w-full py-2 text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Back to sign in
                </button>
              </form>
            </div>
          )}
        </div>
      </main>

      <footer className="py-4 px-6 border-t border-slate-200 bg-white text-center text-xs text-slate-500">
        ExamLock Supervised Examination Platform
      </footer>
    </div>
  );
}
