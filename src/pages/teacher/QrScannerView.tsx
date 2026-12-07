import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CameraOff, CheckCircle2, Flashlight, KeyRound, ShieldAlert, XCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExamSocket } from '../../hooks/useExamSocket';
import type {
  TeacherAssignedExamRecord,
  TeacherExamCheckInItem,
  TeacherQrAuthorizeResult,
  TeacherQrValidationResult,
  WsServerEvent,
} from '../../shared/types';

export function QrScannerView({ initialExamId }: { initialExamId?: string }) {
  const { apiFetch } = useAuth();

  const [exams, setExams] = useState<TeacherAssignedExamRecord[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>(initialExamId || 'all');
  const [checkIns, setCheckIns] = useState<TeacherExamCheckInItem[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [loadingCheckIns, setLoadingCheckIns] = useState(false);

  // Camera state
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scannerRegionId = 'examlock-qr-reader';
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const validatingRef = useRef(false);

  // Manual fallback & validation state
  const [manualToken, setManualToken] = useState('');
  const [validating, setValidating] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [verification, setVerification] = useState<TeacherQrValidationResult | null>(null);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [pendingEntryMethod, setPendingEntryMethod] = useState<'camera' | 'manual'>('camera');
  const [authorizing, setAuthorizing] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const loadExams = useCallback(async () => {
    setLoadingExams(true);
    try {
      const res = await apiFetch<{ items: TeacherAssignedExamRecord[] }>('/api/teacher/exams');
      setExams(res.items);
      setSelectedExamId((prev) => {
        if (prev && prev !== 'all' && res.items.some((e) => e.id === prev)) return prev;
        const firstActive = res.items.find((e) => e.status === 'active');
        return firstActive?.id ?? res.items[0]?.id ?? 'all';
      });
    } catch {
      // handled cleanly via empty list
    } finally {
      setLoadingExams(false);
    }
  }, [apiFetch]);

  const loadCheckIns = useCallback(
    async (examId: string) => {
      if (!examId || examId === 'all') {
        setCheckIns([]);
        return;
      }
      setLoadingCheckIns(true);
      try {
        const res = await apiFetch<{ items: TeacherExamCheckInItem[] }>(
          `/api/teacher/exams/${examId}/check-ins`
        );
        setCheckIns(res.items);
      } catch {
        setCheckIns([]);
      } finally {
        setLoadingCheckIns(false);
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  useEffect(() => {
    void loadCheckIns(selectedExamId);
  }, [loadCheckIns, selectedExamId]);

  useExamSocket(
    useCallback(
      (event: WsServerEvent) => {
        if (event.type === 'checkin:updated') {
          if (selectedExamId !== 'all' && event.examId === selectedExamId) {
            void loadCheckIns(selectedExamId);
          }
        }
      },
      [loadCheckIns, selectedExamId]
    )
  );

  const stopCamera = useCallback(async () => {
    const instance = scannerRef.current;
    if (!instance) {
      setCameraActive(false);
      setTorchSupported(false);
      setTorchOn(false);
      return;
    }
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
      instance.clear();
    } catch {
      // ignore stop errors when camera was already closed
    } finally {
      scannerRef.current = null;
      setCameraActive(false);
      setTorchSupported(false);
      setTorchOn(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, [stopCamera]);

  const validateToken = useCallback(
    async (token: string, entryMethod: 'camera' | 'manual') => {
      const trimmed = token.trim();
      if (!trimmed || validatingRef.current) return;
      validatingRef.current = true;
      setValidating(true);
      setScanError(null);
      setBannerMessage(null);

      try {
        const res = await apiFetch<{ item: TeacherQrValidationResult }>('/api/teacher/qr/validate', {
          method: 'POST',
          body: JSON.stringify({
            token: trimmed,
            expectedExamId: selectedExamId,
            entryMethod,
          }),
        });
        setVerification(res.item);
        setPendingToken(trimmed);
        setPendingEntryMethod(entryMethod);
        setRejectReason('');
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Unable to validate QR code.');
      } finally {
        setValidating(false);
        validatingRef.current = false;
      }
    },
    [apiFetch, selectedExamId]
  );

  const startCamera = async () => {
    setCameraError(null);
    setScanError(null);
    await stopCamera();

    try {
      const scanner = new Html5Qrcode(scannerRegionId, { verbose: false });
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 240, height: 240 },
        },
        (decodedText) => {
          void validateToken(decodedText, 'camera');
        },
        () => {
          // ignore per-frame decode misses
        }
      );
      setCameraActive(true);

      try {
        const caps = scanner.getRunningTrackCameraCapabilities();
        setTorchSupported(caps.torchFeature().isSupported());
      } catch {
        setTorchSupported(false);
      }
    } catch (err) {
      scannerRef.current = null;
      setCameraActive(false);
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed')) {
        setCameraError(
          'Camera permission was blocked. Allow camera access in your browser site settings (lock icon in the address bar) and try again.'
        );
      } else {
        setCameraError(
          'No camera device is available or accessible here. Use a mobile/laptop camera or enable manual token fallback for the exam.'
        );
      }
    }
  };

  const toggleTorch = async () => {
    const scanner = scannerRef.current;
    if (!scanner || !torchSupported) return;
    try {
      const next = !torchOn;
      await scanner.getRunningTrackCameraCapabilities().torchFeature().apply(next);
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await validateToken(manualToken, 'manual');
  };

  const handleDecision = async (decision: 'authorize' | 'reject') => {
    if (!pendingToken) return;
    setAuthorizing(true);
    setScanError(null);
    try {
      const res = await apiFetch<{ item: TeacherQrAuthorizeResult }>('/api/teacher/qr/authorize', {
        method: 'POST',
        body: JSON.stringify({
          token: pendingToken,
          expectedExamId: selectedExamId,
          entryMethod: pendingEntryMethod,
          decision,
          reason: decision === 'reject' ? rejectReason : undefined,
        }),
      });
      const studentName = verification?.student.fullName ?? 'Student';
      const studentNumber = verification?.student.studentNumber ?? '';
      setBannerMessage(
        decision === 'authorize'
          ? `Authorized ${studentName} (${studentNumber}) for ${verification?.exam.title ?? 'examination'}.`
          : `Declined check-in for ${studentName} (${studentNumber}).`
      );
      setVerification(null);
      setPendingToken(null);
      setManualToken('');
      setRejectReason('');
      if (res.item.examId && (selectedExamId === res.item.examId || selectedExamId === 'all')) {
        await loadCheckIns(selectedExamId === 'all' ? res.item.examId : selectedExamId);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Unable to complete verification decision.');
    } finally {
      setAuthorizing(false);
    }
  };

  const selectedExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) ?? null,
    [exams, selectedExamId]
  );

  const manualFallbackAllowed = useMemo(() => {
    if (selectedExam) return selectedExam.allowManualQrFallback;
    return exams.some((e) => e.status === 'active' && e.allowManualQrFallback);
  }, [exams, selectedExam]);

  const counts = useMemo(() => {
    return {
      pending: checkIns.filter((c) => c.status === 'PENDING_AUTHORIZATION').length,
      authorized: checkIns.filter((c) => c.status === 'AUTHORIZED').length,
      inProgress: checkIns.filter((c) => c.status === 'IN_PROGRESS').length,
    };
  }, [checkIns]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">QR Check-In Scanner</h1>
          <p className="mt-1 text-sm text-slate-600">
            Scan student check-in QR codes, verify identity, and confirm authorization explicitly.
          </p>
        </div>

        <div className="w-full sm:w-80">
          <label htmlFor="scanner-exam-select" className="sr-only">
            Select assigned examination
          </label>
          <select
            id="scanner-exam-select"
            aria-label="Select assigned examination"
            value={selectedExamId}
            onChange={(e) => {
              setSelectedExamId(e.target.value);
              setVerification(null);
              setPendingToken(null);
              setScanError(null);
            }}
            className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
          >
            <option value="all">All assigned examinations</option>
            {exams.map((exam) => (
              <option key={exam.id} value={exam.id}>
                {exam.subjectCode ? `${exam.subjectCode} · ` : ''}
                {exam.title} ({exam.status})
              </option>
            ))}
          </select>
        </div>
      </div>

      {!loadingExams && exams.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">No assigned examinations available</p>
          <p className="text-sm text-slate-600">
            An administrator must assign you to a scheduled or active examination before you can authorize student check-ins.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Camera Scanner + Manual Fallback + Verification Panel */}
          <div className="lg:col-span-6 space-y-5">
            {bannerMessage && (
              <div
                role="status"
                className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-900 flex items-start gap-2.5"
              >
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
                <span>{bannerMessage}</span>
              </div>
            )}

            {scanError && (
              <div
                role="alert"
                className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 flex items-start gap-2.5"
              >
                <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
                <span>{scanError}</span>
              </div>
            )}

            {/* Verification Confirmation Panel */}
            {verification && (
              <section
                aria-label="Student Verification Panel"
                className="bg-white border-2 border-blue-900 rounded-xl p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-blue-900 uppercase tracking-wide">
                      Identity Verification Required
                    </p>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900">
                      {verification.student.fullName}
                    </h2>
                    <p className="text-sm font-mono text-slate-700">
                      ID: {verification.student.studentNumber}
                      {verification.student.batchName ? ` · ${verification.student.batchName}` : ''}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-emerald-700 shrink-0">
                    QR Token Valid
                  </span>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1">
                  <p className="font-semibold text-slate-900">
                    {verification.exam.subjectCode ? `${verification.exam.subjectCode} · ` : ''}
                    {verification.exam.title}
                  </p>
                  <p className="text-slate-600">
                    Current state: <span className="font-mono">{verification.sessionStatus}</span> · Expires at{' '}
                    <span className="font-mono tabular-nums">
                      {new Date(verification.expiresAt).toLocaleTimeString()}
                    </span>
                  </p>
                </div>

                {verification.previousAttemptWarning && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                    {verification.previousAttemptWarning}
                  </div>
                )}

                <div>
                  <label htmlFor="reject-reason" className="block text-xs font-medium text-slate-700">
                    Decline reason (only needed if declining)
                  </label>
                  <input
                    id="reject-reason"
                    type="text"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Optional note, e.g., ID mismatch"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={authorizing}
                    onClick={() => void handleDecision('authorize')}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    <span>{authorizing ? 'Authorizing...' : 'Authorize Student'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={authorizing}
                    onClick={() => void handleDecision('reject')}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-60 cursor-pointer"
                  >
                    <XCircle className="w-4 h-4" aria-hidden="true" />
                    <span>Decline</span>
                  </button>
                  <button
                    type="button"
                    disabled={authorizing}
                    onClick={() => {
                      setVerification(null);
                      setPendingToken(null);
                    }}
                    className="min-h-[44px] px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </section>
            )}

            {/* Camera Scanner Card */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Camera QR Scanner
                  </h2>
                  <p className="text-xs text-slate-500">
                    Prefers rear camera on phones and tablets. Confirmation is always required before authorization.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {cameraActive && torchSupported && (
                    <button
                      type="button"
                      onClick={() => void toggleTorch()}
                      className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border rounded-lg cursor-pointer ${
                        torchOn
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Flashlight className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{torchOn ? 'Torch On' : 'Torch'}</span>
                    </button>
                  )}

                  {cameraActive ? (
                    <button
                      type="button"
                      onClick={() => void stopCamera()}
                      className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <CameraOff className="w-4 h-4" aria-hidden="true" />
                      <span>Stop Camera</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startCamera()}
                      className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" aria-hidden="true" />
                      <span>Start Camera</span>
                    </button>
                  )}
                </div>
              </div>

              {cameraError && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                  {cameraError}
                </div>
              )}

              <div className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden min-h-[220px] flex flex-col items-center justify-center">
                <div id={scannerRegionId} className="w-full" />
                {!cameraActive && (
                  <div className="p-6 text-center space-y-1.5">
                    <Camera className="w-8 h-8 mx-auto text-slate-400" aria-hidden="true" />
                    <p className="text-sm font-medium text-slate-700">Camera scanner paused</p>
                    <p className="text-xs text-slate-500 max-w-xs">
                      Tap Start Camera and point at the student&apos;s check-in QR screen.
                    </p>
                  </div>
                )}
              </div>
            </section>

            {/* Manual Fallback (Only when exam administrator enabled it) */}
            {manualFallbackAllowed ? (
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-slate-700" aria-hidden="true" />
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Manual Token Entry Fallback
                  </h2>
                </div>
                <p className="text-xs text-slate-500">
                  Enabled by administrator for camera-unavailable fallback. Subject to identical server validation and explicit identity confirmation.
                </p>
                <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    aria-label="Manual QR check-in token"
                    value={manualToken}
                    onChange={(e) => setManualToken(e.target.value)}
                    placeholder="Paste student's 2-minute check-in token..."
                    className="flex-1 px-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                  />
                  <button
                    type="submit"
                    disabled={validating || !manualToken.trim()}
                    className="min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                  >
                    {validating ? 'Validating...' : 'Verify Token'}
                  </button>
                </form>
              </section>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs text-slate-500">
                Manual token entry is disabled for the selected examination. Use camera QR scanning.
              </div>
            )}
          </div>

          {/* Right: Live Check-In Roster */}
          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Examination Check-In Queue
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedExam
                    ? `${selectedExam.title} · Pending ${counts.pending} · Authorized ${counts.authorized} · In Progress ${counts.inProgress}`
                    : 'Select a specific examination above to inspect its check-in roster'}
                </p>
              </div>
            </div>

            {selectedExamId === 'all' ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Select an examination from the dropdown to inspect waiting and authorized candidates.
              </div>
            ) : loadingCheckIns && checkIns.length === 0 ? (
              <div className="p-6 space-y-3" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-12 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : checkIns.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No students have opened QR check-in for this examination yet.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {checkIns.map((item) => (
                  <li key={item.sessionId} className="px-6 py-3.5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{item.studentName}</p>
                      <p className="text-xs text-slate-500 font-mono truncate">
                        {item.studentNumber}
                        {item.batchName ? ` · ${item.batchName}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`text-xs font-semibold ${
                          item.status === 'AUTHORIZED' || item.status === 'IN_PROGRESS'
                            ? 'text-emerald-700'
                            : item.status === 'PENDING_AUTHORIZATION'
                              ? 'text-blue-800'
                              : item.status === 'CANCELLED' || item.status === 'SUSPENDED'
                                ? 'text-red-700'
                                : 'text-slate-600'
                        }`}
                      >
                        {item.status}
                      </p>
                      {item.authorizedAt && (
                        <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {new Date(item.authorizedAt).toLocaleTimeString()}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
