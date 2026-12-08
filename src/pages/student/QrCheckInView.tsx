import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Copy, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import QRCode from 'qrcode';
import { useAuth } from '../../context/AuthContext';
import { useExamSocket } from '../../hooks/useExamSocket';
import { enterExamFullscreen, exitExamFullscreen } from '../../lib/examLockdown';
import type { StudentCheckInState, WsServerEvent } from '../../shared/types';

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function QrCheckInView({
  examId,
  onBack,
  onStartSession,
}: {
  examId: string;
  onBack: () => void;
  onStartSession: (sessionId: string) => void;
}) {
  const { apiFetch } = useAuth();
  const [state, setState] = useState<StudentCheckInState | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [startingExam, setStartingExam] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [closedNotice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('closed') === 'fullscreen';
  });

  const serverOffsetMsRef = useRef(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const applyServerState = useCallback(async (next: StudentCheckInState) => {
    const serverMs = Date.parse(next.serverNow);
    if (!Number.isNaN(serverMs)) {
      serverOffsetMsRef.current = serverMs - Date.now();
    }
    setState(next);

    if (next.qrToken && next.sessionStatus === 'PENDING_AUTHORIZATION') {
      const url = await QRCode.toDataURL(next.qrToken, {
        width: 280,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0F172A',
          light: '#FFFFFF',
        },
      });
      setQrDataUrl(url);
    } else if (next.sessionStatus !== 'PENDING_AUTHORIZATION') {
      setQrDataUrl(null);
    }
  }, []);

  const initCheckIn = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ item: StudentCheckInState }>('/api/student/check-in/create', {
        method: 'POST',
        body: JSON.stringify({ examId }),
      });
      await applyServerState(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start check-in.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, applyServerState, examId]);

  useEffect(() => {
    void initCheckIn();
  }, [initCheckIn]);

  // Countdown tick synced via server offset
  useEffect(() => {
    if (!state?.qrExpiresAt || state.sessionStatus !== 'PENDING_AUTHORIZATION') {
      setRemainingSeconds(0);
      return;
    }

    const computeRemaining = () => {
      const serverNowApprox = Date.now() + serverOffsetMsRef.current;
      const diffSec = Math.ceil((Date.parse(state.qrExpiresAt!) - serverNowApprox) / 1000);
      setRemainingSeconds(Math.max(0, diffSec));
    };

    computeRemaining();
    const timer = window.setInterval(computeRemaining, 500);
    return () => window.clearInterval(timer);
  }, [state?.qrExpiresAt, state?.sessionStatus]);

  // Real-time WebSocket update for immediate authorization transition
  useExamSocket(
    useCallback(
      (event: WsServerEvent) => {
        if (event.type === 'session:updated' && event.examId === examId) {
          setState((prev) =>
            prev && prev.sessionId === event.sessionId
              ? {
                  ...prev,
                  sessionStatus: event.status,
                  authorizedAt: event.authorizedAt,
                  authorizedByName: event.authorizedByName,
                  qrToken: event.status === 'PENDING_AUTHORIZATION' ? prev.qrToken : null,
                  serverNow: event.serverNow,
                }
              : prev
          );
          if (event.status !== 'PENDING_AUTHORIZATION') {
            setQrDataUrl(null);
          }
        }
      },
      [examId]
    )
  );

  // Authoritative polling fallback every 4 seconds while waiting for teacher scan
  useEffect(() => {
    if (!state?.sessionId || state.sessionStatus !== 'PENDING_AUTHORIZATION') {
      return;
    }
    const interval = window.setInterval(() => {
      apiFetch<{ item: StudentCheckInState }>(`/api/student/sessions/${state.sessionId}/check-in`)
        .then((res) => {
          if (res.item.sessionStatus !== 'PENDING_AUTHORIZATION') {
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    sessionStatus: res.item.sessionStatus,
                    authorizedAt: res.item.authorizedAt,
                    authorizedByName: res.item.authorizedByName,
                    qrToken: null,
                    serverNow: res.item.serverNow,
                  }
                : res.item
            );
            setQrDataUrl(null);
          }
        })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(interval);
  }, [apiFetch, state?.sessionId, state?.sessionStatus]);

  const handleRefreshQr = async () => {
    if (!state) return;
    setRefreshing(true);
    setError(null);
    setCopiedToken(false);
    try {
      const res = await apiFetch<{ item: StudentCheckInState }>('/api/student/qr/refresh', {
        method: 'POST',
        body: JSON.stringify({ sessionId: state.sessionId }),
      });
      await applyServerState(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh QR code.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyToken = async () => {
    if (!state?.qrToken) return;
    try {
      await navigator.clipboard.writeText(state.qrToken);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      // ignore clipboard errors on restricted contexts
    }
  };

  const handleStartExam = async () => {
    if (!state) return;
    // Must run synchronously inside the click handler so the browser grants the
    // fullscreen request before the exam view is mounted.
    void enterExamFullscreen();
    setStartingExam(true);
    setError(null);
    try {
      const res = await apiFetch<{ item: { sessionId: string } }>(
        `/api/exams/${state.examId}/start`,
        {
          method: 'POST',
        }
      );
      onStartSession(res.item.sessionId);
    } catch (err) {
      void exitExamFullscreen();
      setError(err instanceof Error ? err.message : 'Unable to start examination.');
    } finally {
      setStartingExam(false);
    }
  };

  const isExpired = state?.sessionStatus === 'PENDING_AUTHORIZATION' && remainingSeconds <= 0;

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 hover:text-slate-900 py-2 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to My Examinations</span>
        </button>
      </div>

      {closedNotice && (
        <div
          role="status"
          className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-900 space-y-1"
        >
          <p className="font-semibold">Your examination was closed</p>
          <p>
            Fullscreen mode was exited or the examination window was left, so the attempt ended
            automatically. Wait for your invigilator to scan the new QR code below, then you can try
            again.
          </p>
        </div>
      )}

      {loading && (
        <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4" aria-busy="true">
          <div className="h-6 w-56 bg-slate-100 rounded animate-pulse" />
          <div className="h-64 w-64 mx-auto bg-slate-100 rounded-xl animate-pulse" />
        </div>
      )}

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 space-y-3">
          <p>{error}</p>
          {!state && (
            <button
              type="button"
              onClick={() => void initCheckIn()}
              className="px-3.5 py-2 text-xs font-semibold bg-white border border-red-300 text-red-900 rounded-lg hover:bg-red-100 cursor-pointer"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {state && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-5 border-b border-slate-200 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
              <span className="font-mono font-semibold text-slate-800">
                {state.subjectCode ?? 'SUBJECT'}
              </span>
              <span>· {state.subjectName}</span>
              <span className="font-mono tabular-nums">
                · {Math.round(state.durationSeconds / 60)} min duration
              </span>
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">{state.examTitle}</h1>
            <p className="text-sm text-slate-600">
              {state.studentName} · <span className="font-mono">{state.studentNumber}</span>
              {state.batchName ? ` · ${state.batchName}` : ''}
            </p>
          </div>

          <div className="p-6 sm:p-8 flex flex-col items-center text-center space-y-5">
            {state.sessionStatus === 'PENDING_AUTHORIZATION' && (
              <>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    {isExpired
                      ? 'QR Code Expired'
                      : 'Waiting for Invigilator Authorization'}
                  </p>
                  <p className="text-xs text-slate-600 max-w-md">
                    Present this screen to your invigilator. Codes are single-use and expire automatically after 2 minutes.
                  </p>
                </div>

                {qrDataUrl && (
                  <div
                    className={`p-4 bg-white border rounded-xl ${
                      isExpired ? 'border-amber-300 opacity-45' : 'border-slate-300'
                    }`}
                  >
                    <img
                      src={qrDataUrl}
                      alt="Exam check-in QR code"
                      width={260}
                      height={260}
                      className="w-[240px] h-[240px] sm:w-[260px] sm:h-[260px]"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <p className="text-xs font-medium text-slate-500">Time remaining</p>
                  <p
                    className={`font-mono text-2xl font-bold tabular-nums ${
                      isExpired
                        ? 'text-red-700'
                        : remainingSeconds <= 20
                          ? 'text-amber-700'
                          : 'text-slate-900'
                    }`}
                  >
                    {isExpired ? '00:00 (Expired)' : formatCountdown(remainingSeconds)}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleRefreshQr()}
                  disabled={refreshing}
                  className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{refreshing ? 'Refreshing...' : 'Refresh QR Code'}</span>
                </button>

                {state.allowManualQrFallback && state.qrToken && !isExpired && (
                  <div className="w-full max-w-md p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-left space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        Manual Check-In Code (fallback if scanner camera unavailable)
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyToken()}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{copiedToken ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <p
                      data-testid="student-manual-qr-token"
                      className="font-mono text-xs text-slate-800 break-all select-all"
                    >
                      {state.qrToken}
                    </p>
                  </div>
                )}
              </>
            )}

            {state.sessionStatus === 'AUTHORIZED' && (
              <div className="py-4 space-y-4 max-w-md">
                <div className="mx-auto w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
                  <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Authorization Confirmed
                  </h2>
                  <p className="text-sm text-slate-600">
                    Verified by {state.authorizedByName ?? 'your invigilator'}
                    {state.authorizedAt ? ` at ${new Date(state.authorizedAt).toLocaleTimeString()}` : ''}.
                  </p>
                </div>

                {state.instructions && (
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-left text-xs text-slate-700">
                    {state.instructions}
                  </div>
                )}

                <button
                  type="button"
                  disabled={startingExam}
                  onClick={() => void handleStartExam()}
                  className="w-full py-3 px-4 bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {startingExam ? 'Starting Examination...' : 'Start Examination'}
                </button>
              </div>
            )}

            {state.sessionStatus === 'IN_PROGRESS' && (
              <div className="py-4 space-y-4 max-w-md">
                <ShieldCheck className="w-10 h-10 mx-auto text-blue-900" aria-hidden="true" />
                <div className="space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Examination Session Active
                  </h2>
                  <p className="text-sm text-slate-600">
                    Your examination attempt is in progress with saved answers preserved.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void enterExamFullscreen();
                    onStartSession(state.sessionId);
                  }}
                  className="w-full py-3 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold rounded-lg cursor-pointer"
                >
                  Resume Examination
                </button>
              </div>
            )}

            {state.sessionStatus === 'CANCELLED' && (
              <div className="py-4 space-y-4 max-w-md">
                <XCircle className="w-10 h-10 mx-auto text-red-700" aria-hidden="true" />
                <div className="space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Check-In Declined
                  </h2>
                  <p className="text-sm text-slate-600">
                    Your invigilator declined this check-in request. Please speak with your invigilator before requesting a new QR code.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void initCheckIn()}
                  className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  Request New Check-In
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
