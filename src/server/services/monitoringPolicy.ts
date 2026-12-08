import type {
  IncidentEventType,
  IncidentSeverity,
  ViolationPolicy,
} from '../../shared/types.ts';

export const PENALTY_INCIDENT_TYPES: ReadonlySet<IncidentEventType> = new Set([
  'FULLSCREEN_EXIT',
  'PAGE_HIDDEN',
  'WINDOW_BLUR',
]);

// Leaving fullscreen or hiding the document ends the attempt immediately; the
// candidate can only retry after a fresh invigilator QR authorization.
export const TERMINATION_INCIDENT_TYPES: ReadonlySet<IncidentEventType> = new Set([
  'FULLSCREEN_EXIT',
  'PAGE_HIDDEN',
]);

export function isTerminationIncidentType(eventType: IncidentEventType): boolean {
  return TERMINATION_INCIDENT_TYPES.has(eventType);
}

export const SAME_TYPE_COOLDOWN_MS = 10_000;
export const BLUR_AFTER_HIDDEN_SUPPRESSION_MS = 4_000;
export const HEARTBEAT_STALE_SECONDS = 45;

export function isPenaltyIncidentType(eventType: IncidentEventType): boolean {
  return PENALTY_INCIDENT_TYPES.has(eventType);
}

export function defaultSeverityForIncident(eventType: IncidentEventType): IncidentSeverity {
  switch (eventType) {
    case 'FULLSCREEN_EXIT':
    case 'PAGE_HIDDEN':
    case 'MANUAL_TEACHER_FLAG':
      return 'high';
    case 'WINDOW_BLUR':
    case 'UNUSUAL_SESSION_RECONNECT':
      return 'medium';
    case 'CONNECTION_INTERRUPTION':
    case 'HEARTBEAT_MISSED':
      return 'low';
  }
}

export interface RecentIncidentSample {
  eventType: IncidentEventType;
  recordedAtMs: number;
}

export function shouldSuppressDuplicateIncident(params: {
  eventType: IncidentEventType;
  nowMs: number;
  recentIncidents: RecentIncidentSample[];
  sameTypeCooldownMs?: number;
  blurSuppressionMs?: number;
}): { suppress: boolean; reason: string | null } {
  const sameCooldown = params.sameTypeCooldownMs ?? SAME_TYPE_COOLDOWN_MS;
  const blurSuppress = params.blurSuppressionMs ?? BLUR_AFTER_HIDDEN_SUPPRESSION_MS;

  for (const prev of params.recentIncidents) {
    const ageMs = params.nowMs - prev.recordedAtMs;
    if (ageMs < 0) continue;

    if (prev.eventType === params.eventType && ageMs < sameCooldown) {
      return {
        suppress: true,
        reason: `Cooldown active for ${params.eventType}.`,
      };
    }

    // A single tab switch triggers both visibilitychange (hidden) and window blur;
    // suppress the secondary blur event so one action never double-counts as two strikes.
    if (
      params.eventType === 'WINDOW_BLUR' &&
      prev.eventType === 'PAGE_HIDDEN' &&
      ageMs < blurSuppress
    ) {
      return {
        suppress: true,
        reason: 'Window blur immediately followed page visibility change.',
      };
    }
  }

  return { suppress: false, reason: null };
}

export function evaluateViolationThreshold(params: {
  eventType: IncidentEventType;
  nextPenaltyCount: number;
  policy: ViolationPolicy;
}): {
  action: 'logged' | 'warned';
  warningMessage: string | null;
} {
  // Network drops and missed heartbeats are informational reliability logs only;
  // they never automatically warn or close a student's attempt.
  if (!isPenaltyIncidentType(params.eventType)) {
    return {
      action: 'logged',
      warningMessage: null,
    };
  }

  const { warningThreshold, suspendThreshold } = params.policy;
  if (warningThreshold > 0 && params.nextPenaltyCount >= warningThreshold) {
    return {
      action: 'warned',
      warningMessage: `Window focus was lost (${params.nextPenaltyCount}/${suspendThreshold}). Keep this examination window focused — leaving fullscreen or switching tabs closes the attempt immediately.`,
    };
  }

  return {
    action: 'logged',
    warningMessage: null,
  };
}

export function computeHeartbeatAge(
  lastHeartbeatAt: string | null,
  nowMs: number = Date.now(),
  staleThresholdSeconds: number = HEARTBEAT_STALE_SECONDS
): { heartbeatAgeSeconds: number | null; isHeartbeatStale: boolean } {
  if (!lastHeartbeatAt) {
    return { heartbeatAgeSeconds: null, isHeartbeatStale: true };
  }
  const hbMs = Date.parse(lastHeartbeatAt);
  if (Number.isNaN(hbMs)) {
    return { heartbeatAgeSeconds: null, isHeartbeatStale: true };
  }
  const ageSeconds = Math.max(0, Math.floor((nowMs - hbMs) / 1000));
  return {
    heartbeatAgeSeconds: ageSeconds,
    isHeartbeatStale: ageSeconds > staleThresholdSeconds,
  };
}
