import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  CloudOff,
  Maximize2,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExamSocket } from '../../hooks/useExamSocket';
import {
  enterExamFullscreen,
  exitExamFullscreen,
  installExamContentGuards,
  isFullscreenActive,
  isFullscreenSupported,
  lockExamKeyboard,
  unlockExamKeyboard,
} from '../../lib/examLockdown';
import type {
  AnswerPayload,
  HeartbeatAckResult,
  IncidentEventType,
  RecordIncidentResult,
  SaveAnswerResult,
  SavedAnswerState,
  StudentExamAttemptState,
  StudentQuestionPayload,
  SubmitExamResult,
  WsServerEvent,
} from '../../shared/types';

function formatTimer(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function isAnsweredPayload(q: StudentQuestionPayload, ans?: AnswerPayload): boolean {
  if (!ans) return false;
  if (q.questionType === 'mcq_single') {
    return Boolean(ans.selectedOptionId && ans.selectedOptionId.trim().length > 0);
  }
  if (q.questionType === 'mcq_multi') {
    return Array.isArray(ans.selectedOptionIds) && ans.selectedOptionIds.length > 0;
  }
  return typeof ans.textAnswer === 'string' && ans.textAnswer.trim().length > 0;
}

type SyncState = 'saved' | 'saving' | 'offline_pending' | 'error';

interface LocalDraftMap {
  [questionId: string]: {
    answer: AnswerPayload;
    updatedAt: string;
  };
}

function draftStorageKey(sessionId: string): string {
  return `examlock_draft_${sessionId}`;
}

function navStorageKey(sessionId: string): string {
  return `examlock_nav_${sessionId}`;
}

function readLocalDrafts(sessionId: string): LocalDraftMap {
  try {
    const raw = window.localStorage.getItem(draftStorageKey(sessionId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as LocalDraftMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalDraft(sessionId: string, questionId: string, answer: AnswerPayload) {
  try {
    const existing = readLocalDrafts(sessionId);
    existing[questionId] = { answer, updatedAt: new Date().toISOString() };
    window.localStorage.setItem(draftStorageKey(sessionId), JSON.stringify(existing));
  } catch {
    // ignore storage quota errors
  }
}

function removeLocalDraft(sessionId: string, questionId: string) {
  try {
    const existing = readLocalDrafts(sessionId);
    if (!(questionId in existing)) return;
    delete existing[questionId];
    if (Object.keys(existing).length === 0) {
      window.localStorage.removeItem(draftStorageKey(sessionId));
    } else {
      window.localStorage.setItem(draftStorageKey(sessionId), JSON.stringify(existing));
    }
  } catch {
    // ignore
  }
}

function clearAllLocalDrafts(sessionId: string) {
  try {
    window.localStorage.removeItem(draftStorageKey(sessionId));
    window.sessionStorage.removeItem(navStorageKey(sessionId));
  } catch {
    // ignore
  }
}

export function ExamSessionView({
  sessionId,
  onBackToDashboard,
  onReturnToCheckIn,
}: {
  sessionId: string;
  onBackToDashboard: () => void;
  onReturnToCheckIn?: (examId: string) => void;
}) {
  const { user, apiFetch } = useAuth();
  const [attempt, setAttempt] = useState<StudentExamAttemptState | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerPayload>>({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [furthestIndex, setFurthestIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<SyncState>('saved');
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitSummary, setSubmitSummary] = useState<SubmitExamResult | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );
  const [fullscreenFallbackMessage, setFullscreenFallbackMessage] = useState<string | null>(null);
  const [warningBanner, setWarningBanner] = useState<string | null>(null);
  const [breach, setBreach] = useState<{ eventType: 'FULLSCREEN_EXIT' | 'PAGE_HIDDEN' } | null>(null);
  const [terminationError, setTerminationError] = useState<string | null>(null);
  const fullscreenSupported = isFullscreenSupported();

  const serverOffsetMsRef = useRef(0);
  const serverVersionsRef = useRef<Record<string, number>>({});
  const debounceTimersRef = useRef<Record<string, number>>({});
  const pendingAnswersRef = useRef<Record<string, AnswerPayload>>({});
  const savingQueueRef = useRef<Promise<void>>(Promise.resolve());
  const autoExpiredTriggeredRef = useRef(false);
  const wasFullscreenRef = useRef<boolean>(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );
  const lastHiddenAtRef = useRef<number>(0);
  const blurTimerRef = useRef<number | null>(null);
  const wentOfflineAtRef = useRef<number | null>(null);
  const submittingRef = useRef(false);
  // Browser UI (fullscreen/keyboard-lock permission prompts) can blur the page
  // for a moment; ignore monitoring events during that short window.
  const suppressMonitoringUntilRef = useRef(0);
  // A breach is terminal: once the candidate leaves fullscreen or the document
  // becomes hidden, the attempt is closed and cannot be resumed.
  const breachRef = useRef(false);
  const terminationDoneRef = useRef(false);
  const terminationInFlightRef = useRef(false);

  const lockdownRequired =
    attempt?.requireFullscreen === true &&
    fullscreenSupported &&
    attempt.status === 'IN_PROGRESS';
  const lockdownActive =
    attempt?.status === 'IN_PROGRESS' &&
    (breach !== null || (lockdownRequired && !isFullscreen));

  const persistAnswerToServer = useCallback(
    async (questionId: string, answer: AnswerPayload) => {
      setSyncState('saving');
      setActionError(null);

      try {
        const expectedVersion = serverVersionsRef.current[questionId] ?? 0;
        const res = await apiFetch<{ item: SaveAnswerResult }>(
          `/api/sessions/${sessionId}/answers/${questionId}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              ...answer,
              expectedVersion,
            }),
          }
        );
        serverVersionsRef.current[questionId] = res.item.version;
        delete pendingAnswersRef.current[questionId];
        removeLocalDraft(sessionId, questionId);

        const remainingLocal = Object.keys(readLocalDrafts(sessionId));
        setSyncState(remainingLocal.length > 0 ? 'offline_pending' : 'saved');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to save answer.';
        const lower = msg.toLowerCase();

        if (lower.includes('deadline') || lower.includes('closed') || lower.includes('suspended')) {
          setActionError(msg);
          setSyncState('error');
          try {
            const refreshed = await apiFetch<{ item: StudentExamAttemptState }>(
              `/api/sessions/${sessionId}`
            );
            setAttempt(refreshed.item);
            if (
              refreshed.item.status === 'SUBMITTED' ||
              refreshed.item.status === 'AUTO_SUBMITTED' ||
              refreshed.item.status === 'EXPIRED'
            ) {
              clearAllLocalDrafts(sessionId);
            }
          } catch {
            // ignore refresh failure
          }
          return;
        }

        if (lower.includes('newer saved version')) {
          try {
            const refreshed = await apiFetch<{ item: StudentExamAttemptState }>(
              `/api/sessions/${sessionId}`
            );
            for (const [qId, saved] of Object.entries(refreshed.item.answers)) {
              serverVersionsRef.current[qId] = saved.version;
            }
          } catch {
            // ignore
          }
        }

        setSyncState(navigator.onLine ? 'error' : 'offline_pending');
        setActionError(msg);
      }
    },
    [apiFetch, sessionId]
  );

  const enqueueSave = useCallback(
    (questionId: string, answer: AnswerPayload) => {
      savingQueueRef.current = savingQueueRef.current
        .catch(() => undefined)
        .then(() => persistAnswerToServer(questionId, answer));
      return savingQueueRef.current;
    },
    [persistAnswerToServer]
  );

  const flushPendingDrafts = useCallback(async () => {
    for (const [qId, timerId] of Object.entries(debounceTimersRef.current)) {
      window.clearTimeout(timerId);
      delete debounceTimersRef.current[qId];
    }

    const combined: Record<string, AnswerPayload> = {};
    const localDrafts = readLocalDrafts(sessionId);
    for (const [qId, entry] of Object.entries(localDrafts)) {
      combined[qId] = entry.answer;
    }
    for (const [qId, ans] of Object.entries(pendingAnswersRef.current)) {
      combined[qId] = ans;
    }

    const qIds = Object.keys(combined);
    for (const qId of qIds) {
      await enqueueSave(qId, combined[qId]!);
    }
  }, [enqueueSave, sessionId]);

  const loadSession = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<{ item: StudentExamAttemptState }>(`/api/sessions/${sessionId}`);
      const data = res.item;

      const serverMs = Date.parse(data.serverNow);
      if (!Number.isNaN(serverMs)) {
        serverOffsetMsRef.current = serverMs - Date.now();
      }

      const initialAnswers: Record<string, AnswerPayload> = {};
      const versions: Record<string, number> = {};
      for (const [qId, saved] of Object.entries(data.answers) as Array<[string, SavedAnswerState]>) {
        initialAnswers[qId] = saved.answer;
        versions[qId] = saved.version;
      }
      serverVersionsRef.current = versions;

      const localDrafts = readLocalDrafts(sessionId);
      const localKeys = Object.keys(localDrafts);
      if (data.status === 'IN_PROGRESS' && localKeys.length > 0) {
        for (const qId of localKeys) {
          initialAnswers[qId] = localDrafts[qId]!.answer;
          pendingAnswersRef.current[qId] = localDrafts[qId]!.answer;
        }
        setSyncState('offline_pending');
      } else if (data.status !== 'IN_PROGRESS') {
        clearAllLocalDrafts(sessionId);
      }

      let initialIdx = 0;
      try {
        const storedNav = window.sessionStorage.getItem(navStorageKey(sessionId));
        if (storedNav !== null) {
          const parsedIdx = Number.parseInt(storedNav, 10);
          if (Number.isInteger(parsedIdx) && parsedIdx >= 0 && parsedIdx < data.questions.length) {
            initialIdx = parsedIdx;
          }
        }
      } catch {
        // ignore storage errors
      }

      setAttempt(data);
      setAnswers(initialAnswers);
      setCurrentIndex(initialIdx);
      setFurthestIndex(initialIdx);

      if (data.status === 'IN_PROGRESS' && localKeys.length > 0 && navigator.onLine) {
        void flushPendingDrafts();
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load examination session.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, flushPendingDrafts, sessionId]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Persist current question index across page reloads (important for forward-only rules)
  useEffect(() => {
    if (!attempt) return;
    try {
      const nextFurthest = Math.max(furthestIndex, currentIndex);
      if (nextFurthest !== furthestIndex) {
        setFurthestIndex(nextFurthest);
      }
      window.sessionStorage.setItem(
        navStorageKey(sessionId),
        String(attempt.allowPreviousNavigation ? currentIndex : nextFurthest)
      );
    } catch {
      // ignore
    }
  }, [attempt, currentIndex, furthestIndex, sessionId]);

  const reportIncident = useCallback(
    async (
      eventType: IncidentEventType,
      metadata?: Record<string, string | number | boolean | null>
    ): Promise<RecordIncidentResult | null> => {
      if (!attempt || attempt.status !== 'IN_PROGRESS' || submittingRef.current) {
        return null;
      }
      try {
        const res = await apiFetch<{ item: RecordIncidentResult }>(
          `/api/sessions/${sessionId}/incidents`,
          {
            method: 'POST',
            body: JSON.stringify({ eventType, metadata }),
          }
        );
        const item = res.item;
        if (item.sessionStatus !== attempt.status) {
          setAttempt((prev) =>
            prev
              ? {
                  ...prev,
                  status: item.sessionStatus,
                  activePenaltyCount: item.penaltyCount,
                  suspensionReason: item.suspensionReason,
                  terminationReason: item.terminationReason,
                }
              : prev
          );
          return item;
        }
        if (item.recorded) {
          setAttempt((prev) =>
            prev
              ? {
                  ...prev,
                  activePenaltyCount: item.penaltyCount,
                }
              : prev
          );
        }
        if (item.warningMessage) {
          setWarningBanner(item.warningMessage);
        }
        return item;
      } catch {
        // Monitoring reports must never block the student's active answering flow
        return null;
      }
    },
    [apiFetch, attempt, sessionId]
  );

  const goToCheckIn = useCallback(() => {
    if (!attempt) return;
    unlockExamKeyboard();
    void exitExamFullscreen();
    if (onReturnToCheckIn) {
      onReturnToCheckIn(attempt.examId);
    } else {
      window.location.assign(
        `/student/check-in/${encodeURIComponent(attempt.examId)}?closed=fullscreen`
      );
    }
  }, [attempt, onReturnToCheckIn]);

  const terminateForBreach = useCallback(
    async (eventType: 'FULLSCREEN_EXIT' | 'PAGE_HIDDEN') => {
      if (terminationDoneRef.current || terminationInFlightRef.current) return;
      terminationInFlightRef.current = true;
      setTerminationError(null);
      try {
        const result = await reportIncident(eventType, {
          trigger: eventType === 'FULLSCREEN_EXIT' ? 'fullscreenchange' : 'visibilitychange',
        });
        if (result && (result.action === 'terminated' || result.sessionStatus === 'TERMINATED')) {
          terminationDoneRef.current = true;
          goToCheckIn();
          return;
        }
        if (!result) {
          setTerminationError(
            'Could not reach the examination server to close this attempt. Reconnect and retry.'
          );
        }
      } finally {
        terminationInFlightRef.current = false;
      }
    },
    [goToCheckIn, reportIncident]
  );

  const handleLockdownBreach = useCallback(
    (eventType: 'FULLSCREEN_EXIT' | 'PAGE_HIDDEN') => {
      if (breachRef.current || submittingRef.current) return;
      breachRef.current = true;
      try {
        window.sessionStorage.setItem(`examlock:breach:${sessionId}`, eventType);
      } catch {
        // ignore storage failures
      }
      setBreach({ eventType });
      void terminateForBreach(eventType);
    },
    [sessionId, terminateForBreach]
  );

  // Keep retrying the close request while the network is unavailable; the
  // examination stays blocked until the server confirms termination.
  useEffect(() => {
    if (!breach || terminationDoneRef.current) return;
    const retry = window.setInterval(() => {
      if (!terminationDoneRef.current) void terminateForBreach(breach.eventType);
    }, 3000);
    return () => window.clearInterval(retry);
  }, [breach, terminateForBreach]);

  // A reload must not restore an attempt that already breached lockdown.
  useEffect(() => {
    if (!attempt || attempt.status !== 'IN_PROGRESS' || breachRef.current) return;
    let flagged = false;
    try {
      flagged = window.sessionStorage.getItem(`examlock:breach:${sessionId}`) !== null;
    } catch {
      // ignore storage failures
    }
    if (flagged) handleLockdownBreach('FULLSCREEN_EXIT');
  }, [attempt?.status, handleLockdownBreach, sessionId]);

  // A server-confirmed terminated attempt returns to QR check-in automatically.
  useEffect(() => {
    if (attempt?.status !== 'TERMINATED') return;
    terminationDoneRef.current = true;
    goToCheckIn();
  }, [attempt?.status, goToCheckIn]);

  const handleEnterFullscreen = useCallback(async () => {
    setFullscreenFallbackMessage(null);
    suppressMonitoringUntilRef.current = Date.now() + 4000;

    const result = await enterExamFullscreen();
    if (result === 'entered') {
      setIsFullscreen(true);
      void lockExamKeyboard();
      return;
    }

    setFullscreenFallbackMessage(
      result === 'unsupported'
        ? 'This browser does not support fullscreen mode. A desktop Chromium-based browser is required for this examination.'
        : 'Your browser blocked fullscreen mode. Allow fullscreen for this site, then press Enter Fullscreen again.'
    );
  }, []);

  // Closing or reloading the tab mid-exam is guarded by the browser prompt.
  useEffect(() => {
    if (attempt?.status !== 'IN_PROGRESS') return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (submittingRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [attempt?.status]);

  // Copy, paste, drag and browser shortcuts are disabled while answering.
  useEffect(() => {
    if (attempt?.status !== 'IN_PROGRESS') return;
    return installExamContentGuards();
  }, [attempt?.status]);

  // Release the lockdown when the attempt ends (submit, auto-submit, terminate).
  useEffect(() => {
    if (!attempt || attempt.status === 'IN_PROGRESS') return;
    unlockExamKeyboard();
    void exitExamFullscreen();
  }, [attempt?.status]);

  // While the blocking overlay is up, drop focus from any question field so
  // keystrokes cannot reach the hidden examination form.
  useEffect(() => {
    if (!lockdownActive) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  }, [lockdownActive]);

  // Network online/offline recovery + non-punitive interruption logging
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      const offlineSince = wentOfflineAtRef.current;
      wentOfflineAtRef.current = null;
      if (attempt?.status === 'IN_PROGRESS') {
        void flushPendingDrafts();
        if (offlineSince !== null) {
          void reportIncident('CONNECTION_INTERRUPTION', {
            trigger: 'browser_online_recovery',
            durationMs: Math.max(0, Date.now() - offlineSince),
          });
        }
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
      wentOfflineAtRef.current = Date.now();
      setSyncState((prev) => (prev === 'saved' ? 'saved' : 'offline_pending'));
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [attempt?.status, flushPendingDrafts, reportIncident]);

  // Periodic student session heartbeat (every 20s while IN_PROGRESS)
  useEffect(() => {
    if (!attempt || attempt.status !== 'IN_PROGRESS') return;

    const sendHeartbeat = () => {
      if (!navigator.onLine || submittingRef.current) return;
      void apiFetch<{ item: HeartbeatAckResult }>(`/api/sessions/${sessionId}/heartbeat`, {
        method: 'POST',
      })
        .then((res) => {
          if (res.item.status !== 'IN_PROGRESS') {
            void loadSession();
          }
        })
        .catch(() => {
          // Non-fatal heartbeat miss; server tracks stale threshold safely
        });
    };

    sendHeartbeat();
    const hbTimer = window.setInterval(sendHeartbeat, 20_000);
    return () => window.clearInterval(hbTimer);
  }, [apiFetch, attempt, loadSession, sessionId]);

  // Observable browser monitoring (fullscreen exit, visibility hidden, cautious 2.5s blur)
  useEffect(() => {
    if (!attempt || attempt.status !== 'IN_PROGRESS') return;

    const isSuppressed = () => Date.now() < suppressMonitoringUntilRef.current;

    const clearBlurTimer = () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        lastHiddenAtRef.current = Date.now();
        clearBlurTimer();
        if (!isSuppressed()) {
          handleLockdownBreach('PAGE_HIDDEN');
        }
      }
    };

    const handleFullscreenChange = () => {
      const activeFs = isFullscreenActive();
      setIsFullscreen(activeFs);

      if (activeFs) {
        // Capture Esc / Ctrl+T / Ctrl+W / Alt+Tab while fullscreen is active.
        void lockExamKeyboard();
      } else {
        unlockExamKeyboard();
        if (wasFullscreenRef.current && !submittingRef.current && !isSuppressed()) {
          handleLockdownBreach('FULLSCREEN_EXIT');
        }
      }

      wasFullscreenRef.current = activeFs;
    };

    const handleWindowBlur = () => {
      if (document.visibilityState === 'hidden' || Date.now() - lastHiddenAtRef.current < 3000) {
        return;
      }
      clearBlurTimer();
      blurTimerRef.current = window.setTimeout(() => {
        blurTimerRef.current = null;
        if (
          document.visibilityState === 'visible' &&
          !document.hasFocus() &&
          !isSuppressed()
        ) {
          void reportIncident('WINDOW_BLUR', {
            trigger: 'window_blur_debounced_2500ms',
          });
        }
      }, 2500);
    };

    const handleWindowFocus = () => {
      clearBlurTimer();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);

    // A page loaded while already in fullscreen (e.g. reload) should lock keys.
    if (isFullscreenActive()) {
      void lockExamKeyboard();
    }

    return () => {
      clearBlurTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [attempt, handleLockdownBreach, reportIncident]);

  // Cleanup debounce timers on unmount
  useEffect(() => {
    return () => {
      for (const timerId of Object.values(debounceTimersRef.current)) {
        window.clearTimeout(timerId);
      }
    };
  }, []);

  // Server-synced countdown timer
  useEffect(() => {
    if (!attempt || attempt.status !== 'IN_PROGRESS') {
      setRemainingSeconds(null);
      return;
    }

    const tick = () => {
      const serverNowApprox = Date.now() + serverOffsetMsRef.current;
      const diffSec = Math.ceil((Date.parse(attempt.endsAt) - serverNowApprox) / 1000);
      const clamped = Math.max(0, diffSec);
      setRemainingSeconds(clamped);

      if (clamped <= 0 && !autoExpiredTriggeredRef.current) {
        autoExpiredTriggeredRef.current = true;
        void apiFetch<{ item: StudentExamAttemptState }>(`/api/sessions/${sessionId}`)
          .then((res) => {
            setAttempt(res.item);
            if (res.item.status !== 'IN_PROGRESS') {
              clearAllLocalDrafts(sessionId);
            }
          })
          .catch(() => {
            autoExpiredTriggeredRef.current = false;
          });
      }
    };

    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [apiFetch, attempt, sessionId]);

  // Real-time WebSocket updates for auto-submit / suspension transitions
  useExamSocket(
    useCallback(
      (event: WsServerEvent) => {
        if (event.type === 'session:updated' && event.sessionId === sessionId) {
          if (event.status !== 'IN_PROGRESS') {
            void loadSession();
          }
        }
      },
      [loadSession, sessionId]
    )
  );

  const handleAnswerChange = (
    question: StudentQuestionPayload,
    nextAnswer: AnswerPayload,
    mode: 'immediate' | 'debounced'
  ) => {
    if (!attempt || attempt.status !== 'IN_PROGRESS') return;

    setAnswers((prev) => ({
      ...prev,
      [question.id]: nextAnswer,
    }));
    pendingAnswersRef.current[question.id] = nextAnswer;
    writeLocalDraft(sessionId, question.id, nextAnswer);

    if (debounceTimersRef.current[question.id]) {
      window.clearTimeout(debounceTimersRef.current[question.id]);
      delete debounceTimersRef.current[question.id];
    }

    if (!navigator.onLine) {
      setSyncState('offline_pending');
      return;
    }

    if (mode === 'immediate') {
      void enqueueSave(question.id, nextAnswer);
    } else {
      setSyncState('saving');
      debounceTimersRef.current[question.id] = window.setTimeout(() => {
        delete debounceTimersRef.current[question.id];
        void enqueueSave(question.id, nextAnswer);
      }, 500);
    }
  };

  const navigateQuestion = (targetIndex: number) => {
    if (!attempt) return;
    if (targetIndex < 0 || targetIndex >= attempt.questions.length) return;
    if (!attempt.allowPreviousNavigation && targetIndex < furthestIndex) return;

    if (navigator.onLine) {
      void flushPendingDrafts();
    }
    setCurrentIndex(targetIndex);
  };

  const handleOpenSubmitModal = async () => {
    if (navigator.onLine) {
      await flushPendingDrafts();
    }
    setSubmitModalOpen(true);
  };

  const handleConfirmSubmit = async () => {
    if (!attempt) return;
    submittingRef.current = true;
    setSubmitting(true);
    setActionError(null);
    try {
      await flushPendingDrafts();
      await savingQueueRef.current.catch(() => undefined);

      const res = await apiFetch<{ item: SubmitExamResult }>(
        `/api/sessions/${sessionId}/submit`,
        {
          method: 'POST',
        }
      );
      clearAllLocalDrafts(sessionId);
      setSubmitSummary(res.item);
      setSubmitModalOpen(false);
      setAttempt((prev) =>
        prev
          ? {
              ...prev,
              status: res.item.status,
              submittedAt: res.item.submittedAt,
            }
          : prev
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to submit examination.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const answeredCount = useMemo(() => {
    if (!attempt) return 0;
    return attempt.questions.filter((q) => isAnsweredPayload(q, answers[q.id])).length;
  }, [answers, attempt]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl p-8 space-y-4" aria-busy="true">
          <div className="h-6 w-56 bg-slate-100 rounded animate-pulse" />
          <div className="h-32 w-full bg-slate-100 rounded animate-pulse" />
          <div className="h-12 w-40 bg-slate-100 rounded animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError || !attempt) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-red-700">
            <ShieldAlert className="w-5 h-5" aria-hidden="true" />
            <h1 className="font-display text-lg font-bold text-slate-900">
              Examination Session Unavailable
            </h1>
          </div>
          <p className="text-sm text-slate-600">
            {loadError ?? 'Could not locate this examination attempt.'}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackToDashboard}
              className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
            >
              Back to My Examinations
            </button>
            <button
              type="button"
              onClick={() => void loadSession()}
              className="px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isClosed =
    attempt.status === 'SUBMITTED' ||
    attempt.status === 'AUTO_SUBMITTED' ||
    attempt.status === 'EXPIRED';

  if (isClosed) {
    const finalSubmittedAt = submitSummary?.submittedAt ?? attempt.submittedAt;
    const finalAnswered = submitSummary?.answeredCount ?? answeredCount;
    const finalTotal = submitSummary?.totalQuestions ?? attempt.questions.length;

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <main className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8 space-y-6 text-center">
          <div className="mx-auto w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
            <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-mono font-semibold text-slate-500">
              {attempt.subjectCode ?? 'EXAM'} · {attempt.subjectName}
            </p>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              {attempt.status === 'AUTO_SUBMITTED'
                ? 'Examination Time Expired — Submitted'
                : 'Examination Submitted'}
            </h1>
            <p className="text-sm text-slate-600">{attempt.examTitle}</p>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 grid grid-cols-2 gap-4 text-left text-xs">
            <div>
              <p className="text-slate-500">Status</p>
              <p className="mt-1 font-mono font-semibold text-slate-900">{attempt.status}</p>
            </div>
            <div>
              <p className="text-slate-500">Questions Answered</p>
              <p className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
                {finalAnswered} of {finalTotal}
              </p>
            </div>
            <div className="col-span-2">
              <p className="text-slate-500">Recorded Submission Timestamp</p>
              <p className="mt-1 font-mono text-slate-800 tabular-nums">
                {finalSubmittedAt ? new Date(finalSubmittedAt).toLocaleString() : 'Recorded'}
              </p>
            </div>
          </div>

          <p className="text-xs text-slate-600">
            All saved answers have been locked on the server. Results will appear in your portal once released by your institution.
          </p>

          <button
            type="button"
            onClick={onBackToDashboard}
            className="w-full sm:w-auto px-6 py-3 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
          >
            Back to My Examinations
          </button>
        </main>
      </div>
    );
  }

  if (attempt.status === 'TERMINATED') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <main className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8 space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-full bg-red-50 border border-red-200 flex items-center justify-center text-red-700">
            <ShieldAlert className="w-6 h-6" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold text-slate-900">
              Examination Closed
            </h1>
            <p className="text-sm text-slate-600">
              This attempt ended automatically because fullscreen mode was exited or the
              examination window was left. Saved answers are locked and the attempt cannot be
              resumed.
            </p>
          </div>
          {attempt.terminationReason && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-left text-xs text-red-900">
              <p className="font-semibold">Recorded reason</p>
              <p className="mt-1">{attempt.terminationReason}</p>
            </div>
          )}
          <p className="text-xs text-slate-600">
            Your invigilator must scan a new QR code before you can try this examination again.
          </p>
          <button
            type="button"
            onClick={goToCheckIn}
            className="w-full sm:w-auto px-6 py-3 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
          >
            Return to QR Check-In
          </button>
        </main>
      </div>
    );
  }

  if (attempt.status === 'SUSPENDED' || attempt.status === 'RESUME_PENDING') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <main className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8 space-y-5 text-center">
          <AlertTriangle className="w-10 h-10 mx-auto text-amber-700" aria-hidden="true" />
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold text-slate-900">
              Examination Session Paused for Invigilator Review
            </h1>
            <p className="text-sm text-slate-600">
              All your saved answers remain preserved. Please contact your invigilator to review and authorize resumption.
            </p>
          </div>
          {attempt.suspensionReason && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-left text-xs text-amber-900">
              <p className="font-semibold">Recorded reason</p>
              <p className="mt-1">{attempt.suspensionReason}</p>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void loadSession()}
              className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
            >
              Check Status
            </button>
            <button
              type="button"
              onClick={onBackToDashboard}
              className="px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Back to My Examinations
            </button>
          </div>
        </main>
      </div>
    );
  }

  const currentQuestion = attempt.questions[currentIndex]!;
  const currentAnswer = answers[currentQuestion.id] ?? {};
  const optionLetters = 'ABCDEFGHIJ';
  const totalQuestions = attempt.questions.length;
  const remainingUnanswered = totalQuestions - answeredCount;
  const progressPct = Math.round(((currentIndex + 1) / Math.max(1, totalQuestions)) * 100);
  const timerUrgent = remainingSeconds !== null && remainingSeconds <= 60;
  const timerWarning = remainingSeconds !== null && remainingSeconds > 60 && remainingSeconds <= 300;

  const syncStatusNode =
    !isOnline || syncState === 'offline_pending' ? (
      <>
        <CloudOff className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
        <span className="text-amber-800 font-medium">Saved locally (offline)</span>
      </>
    ) : syncState === 'saving' ? (
      <>
        <RefreshCw className="w-3.5 h-3.5 text-blue-800 animate-spin" aria-hidden="true" />
        <span className="text-blue-900 font-medium">Saving...</span>
      </>
    ) : syncState === 'error' ? (
      <button
        type="button"
        onClick={() => void flushPendingDrafts()}
        className="text-red-700 font-semibold hover:underline cursor-pointer"
      >
        Not synced — retry
      </button>
    ) : (
      <>
        <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
        <span className="text-slate-600">Saved</span>
      </>
    );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Compact Distraction-Free Sticky Top Bar (<= 15% mobile height) */}
      <header
        inert={lockdownActive || undefined}
        className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 lg:px-6 py-2.5"
      >
        <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-3">
            <span className="font-display text-base font-bold text-slate-900 whitespace-nowrap shrink-0">
              ExamLock
            </span>
            <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
              ·
            </span>
            <span className="hidden sm:inline text-sm font-medium text-slate-700 truncate max-w-[280px]">
              {attempt.examTitle}
            </span>
          </div>

          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-600">
              {syncStatusNode}
            </div>

            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-mono text-sm font-bold tabular-nums whitespace-nowrap shrink-0 ${
                timerUrgent
                  ? 'bg-red-50 border-red-300 text-red-800'
                  : timerWarning
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : 'bg-slate-50 border-slate-200 text-slate-900'
              }`}
              aria-label="Time remaining"
            >
              <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span data-testid="exam-countdown-timer">
                {remainingSeconds === null ? '--:--' : formatTimer(remainingSeconds)}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleOpenSubmitModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Submit Exam</span>
            </button>
          </div>
        </div>
      </header>

      <main
        inert={lockdownActive || undefined}
        className="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 space-y-5"
      >
        {/* Progress bar & candidate subline */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              {user?.fullName}
              {user?.studentNumber ? ` · ID ${user.studentNumber}` : ''}
              {` · ${attempt.subjectCode ?? 'SUBJECT'} · ${attempt.subjectName}`}
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="md:hidden inline-flex items-center gap-1.5">
                {syncStatusNode}
              </span>
              <span className="font-mono tabular-nums">
                Answered {answeredCount} of {totalQuestions} · {attempt.totalAttemptMarks} total marks
              </span>
            </div>
          </div>
          <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-900 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {attempt.requireFullscreen && !fullscreenSupported && (
          <div
            role="region"
            aria-label="Fullscreen unsupported notice"
            className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-slate-800 flex items-start gap-2.5"
          >
            <Maximize2 className="w-4 h-4 text-blue-900 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold text-slate-900">
                This browser does not support fullscreen mode
              </p>
              <p className="text-slate-600">
                A desktop Chromium-based browser is required for this examination. Leaving this
                examination tab or window closes the attempt immediately.
              </p>
            </div>
          </div>
        )}

        {(warningBanner || attempt.activePenaltyCount >= attempt.warningThreshold) && (
          <div
            role="alert"
            className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold">
                  Browser Activity Warning ({attempt.activePenaltyCount} recorded)
                </p>
                <p>
                  {warningBanner ??
                    'Keep this examination tab active and visible. Leaving fullscreen or switching tabs closes this attempt immediately; a new invigilator QR scan would be required to try again.'}
                </p>
              </div>
            </div>
            {warningBanner && (
              <button
                type="button"
                onClick={() => setWarningBanner(null)}
                className="px-3 py-1.5 font-semibold text-amber-900 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 whitespace-nowrap cursor-pointer"
              >
                Dismiss Notice
              </button>
            )}
          </div>
        )}

        {actionError && (
          <div role="alert" className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-center justify-between gap-3">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => void flushPendingDrafts()}
              className="px-3 py-1.5 font-semibold bg-white border border-red-300 rounded-lg hover:bg-red-100 whitespace-nowrap cursor-pointer"
            >
              Retry sync
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Primary Question Stage */}
          <section
            aria-label={`Question ${currentIndex + 1} of ${totalQuestions}`}
            className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                <span className="font-display text-sm font-bold text-slate-900 tabular-nums">
                  Question {currentIndex + 1} of {totalQuestions}
                </span>
                <span className="font-mono tabular-nums">· {currentQuestion.marks} marks</span>
                {currentQuestion.negativeMarks > 0 && (
                  <span className="font-mono text-amber-800 tabular-nums">
                    · -{currentQuestion.negativeMarks} wrong penalty
                  </span>
                )}
                {currentQuestion.topic && <span>· {currentQuestion.topic}</span>}
              </div>
              <span className="text-xs font-medium text-slate-500">
                {currentQuestion.questionType === 'mcq_single'
                  ? 'Single choice'
                  : currentQuestion.questionType === 'mcq_multi'
                    ? 'Multiple selection'
                    : currentQuestion.questionType === 'short_text'
                      ? 'Short answer'
                      : 'Descriptive response'}
              </span>
            </div>

            <div className="space-y-4">
              <h2 className="text-base sm:text-lg font-medium text-slate-900 leading-relaxed whitespace-pre-wrap">
                {currentQuestion.prompt}
              </h2>

              {currentQuestion.codeBlock && (
                <pre className="p-4 bg-slate-900 text-slate-100 rounded-xl font-mono text-xs sm:text-sm overflow-x-auto leading-relaxed">
                  <code>{currentQuestion.codeBlock}</code>
                </pre>
              )}

              {currentQuestion.mediaUrl && !brokenImages[currentQuestion.id] && (
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
                  <img
                    src={currentQuestion.mediaUrl}
                    alt={`Reference visual for Question ${currentIndex + 1}`}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setBrokenImages((prev) => ({ ...prev, [currentQuestion.id]: true }))
                    }
                    className="max-h-80 w-auto mx-auto object-contain"
                  />
                </div>
              )}

              {currentQuestion.mediaUrl && brokenImages[currentQuestion.id] && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500">
                  Attached question media could not be loaded.
                </div>
              )}
            </div>

            {/* Answer Controls */}
            {currentQuestion.questionType === 'mcq_single' && (
              <fieldset className="space-y-3">
                <legend className="sr-only">Choose one option</legend>
                {currentQuestion.options.map((opt, optIdx) => {
                  const selected = currentAnswer.selectedOptionId === opt.id;
                  const letter = optionLetters[optIdx] ?? String(optIdx + 1);
                  return (
                    <label
                      key={opt.id}
                      className={`flex items-start gap-3 p-4 min-h-[48px] rounded-xl border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-blue-50/70 border-blue-800 text-slate-900'
                          : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`question-${currentQuestion.id}`}
                        checked={selected}
                        onChange={() =>
                          handleAnswerChange(
                            currentQuestion,
                            { selectedOptionId: opt.id },
                            'immediate'
                          )
                        }
                        className="mt-1 h-4 w-4 text-blue-900 focus:ring-blue-800 shrink-0"
                      />
                      <span className="font-mono text-xs font-bold text-slate-500 mt-0.5 shrink-0">
                        {letter}.
                      </span>
                      <span className="text-sm leading-relaxed">{opt.optionText}</span>
                    </label>
                  );
                })}
                {currentAnswer.selectedOptionId && (
                  <button
                    type="button"
                    onClick={() =>
                      handleAnswerChange(
                        currentQuestion,
                        { selectedOptionId: null },
                        'immediate'
                      )
                    }
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                  >
                    Clear selection
                  </button>
                )}
              </fieldset>
            )}

            {currentQuestion.questionType === 'mcq_multi' && (
              <fieldset className="space-y-3">
                <legend className="text-xs text-slate-500 mb-2">
                  Select all options that apply (
                  {currentQuestion.multiSelectScoring === 'partial_credit'
                    ? 'partial credit enabled'
                    : 'exact match required'}
                  )
                </legend>
                {currentQuestion.options.map((opt, optIdx) => {
                  const selectedIds = currentAnswer.selectedOptionIds ?? [];
                  const checked = selectedIds.includes(opt.id);
                  const letter = optionLetters[optIdx] ?? String(optIdx + 1);
                  return (
                    <label
                      key={opt.id}
                      className={`flex items-start gap-3 p-4 min-h-[48px] rounded-xl border transition-colors cursor-pointer ${
                        checked
                          ? 'bg-blue-50/70 border-blue-800 text-slate-900'
                          : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          const nextIds = checked
                            ? selectedIds.filter((id) => id !== opt.id)
                            : [...selectedIds, opt.id];
                          handleAnswerChange(
                            currentQuestion,
                            { selectedOptionIds: nextIds },
                            'immediate'
                          );
                        }}
                        className="mt-1 h-4 w-4 rounded text-blue-900 focus:ring-blue-800 shrink-0"
                      />
                      <span className="font-mono text-xs font-bold text-slate-500 mt-0.5 shrink-0">
                        {letter}.
                      </span>
                      <span className="text-sm leading-relaxed">{opt.optionText}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}

            {currentQuestion.questionType === 'short_text' && (
              <div className="space-y-2">
                <label
                  htmlFor={`text-${currentQuestion.id}`}
                  className="block text-xs font-semibold text-slate-700"
                >
                  Your short answer
                </label>
                <input
                  id={`text-${currentQuestion.id}`}
                  type="text"
                  maxLength={currentQuestion.maxLength ?? 500}
                  value={currentAnswer.textAnswer ?? ''}
                  onChange={(e) =>
                    handleAnswerChange(
                      currentQuestion,
                      { textAnswer: e.target.value },
                      'debounced'
                    )
                  }
                  placeholder="Type your concise answer..."
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800"
                />
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {(currentAnswer.textAnswer ?? '').length}
                  {currentQuestion.maxLength ? ` / ${currentQuestion.maxLength}` : ' / 500'} characters
                </p>
              </div>
            )}

            {currentQuestion.questionType === 'long_text' && (
              <div className="space-y-2">
                <label
                  htmlFor={`textarea-${currentQuestion.id}`}
                  className="block text-xs font-semibold text-slate-700"
                >
                  Your descriptive response
                </label>
                <textarea
                  id={`textarea-${currentQuestion.id}`}
                  rows={7}
                  maxLength={currentQuestion.maxLength ?? 10000}
                  value={currentAnswer.textAnswer ?? ''}
                  onChange={(e) =>
                    handleAnswerChange(
                      currentQuestion,
                      { textAnswer: e.target.value },
                      'debounced'
                    )
                  }
                  placeholder="Write your complete explanation here..."
                  className="w-full px-3.5 py-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-800 leading-relaxed"
                />
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {(currentAnswer.textAnswer ?? '').length}
                  {currentQuestion.maxLength ? ` / ${currentQuestion.maxLength}` : ' / 10000'} characters
                </p>
              </div>
            )}

            {/* Question Navigation Footer */}
            <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={
                    currentIndex === 0 || !attempt.allowPreviousNavigation
                  }
                  onClick={() => navigateQuestion(currentIndex - 1)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                {!attempt.allowPreviousNavigation && (
                  <span className="text-xs text-slate-500 hidden sm:inline">
                    Forward-only mode
                  </span>
                )}
              </div>

              {currentIndex < totalQuestions - 1 ? (
                <button
                  type="button"
                  onClick={() => navigateQuestion(currentIndex + 1)}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  <span>Next Question</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleOpenSubmitModal()}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 cursor-pointer"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Review &amp; Submit</span>
                </button>
              )}
            </div>
          </section>

          {/* Question Navigator Sidebar */}
          <aside className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-slate-900">
                  Question Navigator
                </h2>
                <span className="text-xs font-mono text-slate-600 tabular-nums">
                  {answeredCount}/{totalQuestions} answered
                </span>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {attempt.questions.map((q, idx) => {
                  const answered = isAnsweredPayload(q, answers[q.id]);
                  const isCurrent = idx === currentIndex;
                  const lockedBackward = !attempt.allowPreviousNavigation && idx < furthestIndex;

                  return (
                    <button
                      key={q.id}
                      type="button"
                      disabled={lockedBackward}
                      onClick={() => navigateQuestion(idx)}
                      aria-label={`Question ${idx + 1}${answered ? ' (Answered)' : ' (Unanswered)'}${isCurrent ? ' (Current)' : ''}`}
                      className={`h-10 rounded-lg text-xs font-mono font-semibold tabular-nums border transition-colors flex items-center justify-center gap-1 ${
                        isCurrent
                          ? 'bg-blue-900 border-blue-900 text-white'
                          : lockedBackward
                            ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                            : answered
                              ? 'bg-emerald-50 border-emerald-400 text-emerald-900 hover:bg-emerald-100 cursor-pointer'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      <span>{idx + 1}</span>
                      {answered && !isCurrent && (
                        <Check className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-200 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">
                <span>Current: Blue</span>
                <span>· Answered: Checked green</span>
                <span>· Unanswered: White</span>
              </div>
            </div>

            {attempt.instructions && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
                <h3 className="text-xs font-semibold text-slate-800">Examination Instructions</h3>
                <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">
                  {attempt.instructions}
                </p>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <div className="flex items-center gap-2 text-slate-800">
                <ShieldCheck className="w-4 h-4 text-blue-900 shrink-0" aria-hidden="true" />
                <h3 className="text-xs font-semibold">Session Monitoring Disclosure</h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                ExamLock enforces fullscreen and disables copy/paste and common browser shortcuts.
                Exiting fullscreen or switching tabs/windows closes this attempt immediately; a new
                invigilator QR scan is required to try again.
              </p>
              <p className="text-xs text-slate-500 leading-relaxed">
                No webcam, microphone, or keylogging is used, and no keystrokes are transmitted.
                Temporary network interruptions are logged for reliability only and do not close the
                attempt.
              </p>
            </div>
          </aside>
        </div>
      </main>

      {/* Lockdown overlay: the examination cannot be read or answered outside fullscreen */}
      {lockdownActive && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exam-lockdown-title"
          className="fixed inset-0 z-[60] bg-slate-950 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-4 text-center shadow-2xl">
            <div
              className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center ${
                breach
                  ? 'bg-red-50 border border-red-200'
                  : 'bg-blue-50 border border-blue-200'
              }`}
            >
              {breach ? (
                <ShieldAlert className="w-6 h-6 text-red-700" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-6 h-6 text-blue-900" aria-hidden="true" />
              )}
            </div>

            {breach ? (
              <>
                <div className="space-y-1.5">
                  <h2
                    id="exam-lockdown-title"
                    className="font-display text-xl font-bold text-slate-900"
                  >
                    Examination Closed
                  </h2>
                  <p className="text-sm text-slate-600">
                    {breach.eventType === 'FULLSCREEN_EXIT'
                      ? 'Fullscreen mode was exited, so this attempt was closed automatically.'
                      : 'You left the examination window, so this attempt was closed automatically.'}
                  </p>
                  <p className="text-sm text-slate-600">
                    Your invigilator must scan a new QR code before you can try again.
                  </p>
                </div>

                {terminationError ? (
                  <div className="space-y-2">
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5 text-left">
                      {terminationError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void terminateForBreach(breach.eventType)}
                      className="w-full px-4 py-2.5 text-xs font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                    >
                      Retry closing examination
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">Closing the attempt on the server…</p>
                )}

                <p className="text-[11px] leading-relaxed text-slate-500">
                  Exiting fullscreen or switching tabs ends the attempt immediately. This attempt
                  cannot be resumed.
                </p>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h2
                    id="exam-lockdown-title"
                    className="font-display text-xl font-bold text-slate-900"
                  >
                    Fullscreen required
                  </h2>
                  <p className="text-sm text-slate-600">
                    This examination opens in fullscreen. Enter fullscreen to begin; exiting it
                    closes the attempt immediately.
                  </p>
                </div>

                {fullscreenFallbackMessage && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5 text-left">
                    {fullscreenFallbackMessage}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void handleEnterFullscreen()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 cursor-pointer"
                >
                  <Maximize2 className="w-4 h-4" aria-hidden="true" />
                  Enter Fullscreen
                </button>

                <p className="text-[11px] leading-relaxed text-slate-500">
                  Browser security cannot prevent OS-level app switching, but leaving fullscreen
                  or this examination tab is detected and closes the attempt immediately.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {/* Submit Confirmation Modal */}
      {submitModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="submit-exam-title"
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-5 shadow-lg">
            <div className="space-y-1.5">
              <h2 id="submit-exam-title" className="font-display text-lg font-bold text-slate-900">
                Submit Examination?
              </h2>
              <p className="text-sm text-slate-600">
                Once submitted, your answers are final and cannot be changed.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Total questions</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {totalQuestions}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Answered questions</span>
                <span className="font-mono font-semibold text-emerald-800 tabular-nums">
                  {answeredCount}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Unanswered questions</span>
                <span className="font-mono font-semibold text-amber-800 tabular-nums">
                  {remainingUnanswered}
                </span>
              </div>
            </div>

            {remainingUnanswered > 0 && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                You still have {remainingUnanswered} unanswered question
                {remainingUnanswered === 1 ? '' : 's'}. You can return to answer them before submitting.
              </p>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSubmitModalOpen(false)}
                className="px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Continue Exam
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmSubmit()}
                className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
