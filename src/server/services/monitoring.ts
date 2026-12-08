import crypto from 'node:crypto';
import type {
  ExamSessionStatus,
  ExamStatus,
  HeartbeatAckResult,
  IncidentEventType,
  IncidentReviewStatus,
  IncidentSeverity,
  RecordIncidentResult,
  TeacherExamMonitorSnapshot,
  TeacherIncidentRecord,
  TeacherMonitorSessionItem,
  ViolationPolicy,
} from '../../shared/types.ts';
import { writeAuditLog } from '../db/audit.ts';
import {
  parseJsonCol,
  toBool,
  withTransaction,
  type DbClient,
} from '../db/client.ts';
import type { ExamWsHub } from '../ws.ts';
import {
  ExamEngineError,
  finalizeSessionIfExpired,
  notifySessionTransition,
  sweepExpiredExamSessions,
} from './examEngine.ts';
import { DomainError } from './institution.ts';
import {
  HEARTBEAT_STALE_SECONDS,
  computeHeartbeatAge,
  defaultSeverityForIncident,
  evaluateViolationThreshold,
  isPenaltyIncidentType,
  isTerminationIncidentType,
  shouldSuppressDuplicateIncident,
} from './monitoringPolicy.ts';

function parseViolationPolicy(raw: unknown): ViolationPolicy {
  const parsed = parseJsonCol<Partial<ViolationPolicy>>(raw, {});
  return {
    warningThreshold: Number.isInteger(parsed.warningThreshold) ? parsed.warningThreshold! : 1,
    suspendThreshold: Number.isInteger(parsed.suspendThreshold) ? parsed.suspendThreshold! : 2,
    requireFullscreen: parsed.requireFullscreen ?? true,
  };
}

function safeParseMetadata(raw: unknown): Record<string, unknown> {
  const parsed = parseJsonCol<unknown>(raw, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export async function recordStudentHeartbeat(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
  },
  wsHub?: ExamWsHub
): Promise<HeartbeatAckResult> {
  const initialRow = await db.get<{
    id: string;
    exam_id: string;
    student_id: string;
    status: ExamSessionStatus;
    last_heartbeat_at: string | null;
    ends_at: string | null;
    student_is_active: number | boolean;
  }>(
    `SELECT es.id, es.exam_id, es.student_id, es.status, es.last_heartbeat_at, es.ends_at,
            p.is_active AS student_is_active
     FROM exam_sessions es
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     WHERE es.id = ?`,
    params.sessionId
  );

  if (!initialRow) {
    throw new ExamEngineError(404, 'Examination session not found.', 'SESSION_NOT_FOUND');
  }
  if (initialRow.student_id !== params.studentId) {
    throw new ExamEngineError(
      403,
      'You do not have permission to send heartbeats for this session.',
      'FORBIDDEN_SESSION'
    );
  }
  if (!toBool(initialRow.student_is_active)) {
    throw new ExamEngineError(403, 'Student account is inactive.', 'STUDENT_INACTIVE');
  }

  await finalizeSessionIfExpired(db, params.sessionId, params.actorProfileId, wsHub);

  const nowIso = new Date().toISOString();
  const updated = await db.run(
    `UPDATE exam_sessions
     SET last_heartbeat_at = ?, updated_at = ?
     WHERE id = ? AND status = 'IN_PROGRESS'`,
    nowIso,
    nowIso,
    params.sessionId
  );

  const currentRow = await db.get<{
    id: string;
    exam_id: string;
    student_id: string;
    status: ExamSessionStatus;
    last_heartbeat_at: string | null;
    ends_at: string | null;
  }>(
    `SELECT id, exam_id, student_id, status, last_heartbeat_at, ends_at
     FROM exam_sessions
     WHERE id = ?`,
    params.sessionId
  );

  if (!currentRow) {
    throw new ExamEngineError(404, 'Examination session not found.', 'SESSION_NOT_FOUND');
  }

  if (Number(updated.changes) === 1 && wsHub) {
    await wsHub.notifyExamTeachers(currentRow.exam_id, {
      type: 'monitor:heartbeat',
      examId: currentRow.exam_id,
      sessionId: currentRow.id,
      studentId: currentRow.student_id,
      lastHeartbeatAt: nowIso,
      serverNow: nowIso,
    });
  }

  return {
    sessionId: currentRow.id,
    status: currentRow.status,
    lastHeartbeatAt: currentRow.last_heartbeat_at,
    endsAt: currentRow.ends_at,
    serverNow: nowIso,
  };
}

export async function recordStudentIncident(
  db: DbClient,
  params: {
    studentId: string;
    actorProfileId: string;
    sessionId: string;
    eventType: IncidentEventType;
    metadata?: Record<string, unknown>;
  },
  wsHub?: ExamWsHub
): Promise<RecordIncidentResult> {
  const preRow = await db.get<{ id: string; student_id: string; student_is_active: number | boolean }>(
    `SELECT es.id, es.student_id, p.is_active AS student_is_active
     FROM exam_sessions es
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     WHERE es.id = ?`,
    params.sessionId
  );

  if (!preRow) {
    throw new ExamEngineError(404, 'Examination session not found.', 'SESSION_NOT_FOUND');
  }
  if (preRow.student_id !== params.studentId) {
    throw new ExamEngineError(
      403,
      'You do not have permission to record events for this session.',
      'FORBIDDEN_SESSION'
    );
  }
  if (!toBool(preRow.student_is_active)) {
    throw new ExamEngineError(403, 'Student account is inactive.', 'STUDENT_INACTIVE');
  }

  await finalizeSessionIfExpired(db, params.sessionId, params.actorProfileId, wsHub);

  const txOutcome = await withTransaction(db, async (tx) => {
    const row = await tx.get<{
      session_id: string;
      exam_id: string;
      student_id: string;
      student_profile_id: string;
      status: ExamSessionStatus;
      started_at: string | null;
      resumed_at: string | null;
      created_at: string;
      suspension_reason: string | null;
      terminated_at: string | null;
      termination_reason: string | null;
      violation_policy_json: unknown;
    }>(
      `SELECT es.id AS session_id, es.exam_id, es.student_id,
              st.profile_id AS student_profile_id,
              es.status, es.started_at, es.resumed_at, es.created_at,
              es.suspension_reason, es.terminated_at, es.termination_reason,
              e.violation_policy_json
       FROM exam_sessions es
       JOIN students st ON st.id = es.student_id
       JOIN exams e ON e.id = es.exam_id
       WHERE es.id = ?`,
      params.sessionId
    );

    if (!row) {
      throw new ExamEngineError(404, 'Examination session not found.', 'SESSION_NOT_FOUND');
    }

    const policy = parseViolationPolicy(row.violation_policy_json);
    const strikeCutoff = row.resumed_at ?? row.started_at ?? row.created_at;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const penaltyCountRow = await tx.get<{ c: number }>(
      `SELECT COUNT(*) AS c
       FROM incidents
       WHERE session_id = ?
         AND event_type IN ('FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR')
         AND server_recorded_at >= ?`,
      row.session_id,
      strikeCutoff
    );
    const currentPenaltyCount = Number(penaltyCountRow?.c ?? 0);

    if (row.status !== 'IN_PROGRESS') {
      return {
        result: {
          recorded: false,
          deduplicated: false,
          incidentId: null,
          action: 'ignored' as const,
          sessionStatus: row.status,
          penaltyCount: currentPenaltyCount,
          warningThreshold: policy.warningThreshold,
          suspendThreshold: policy.suspendThreshold,
          warningMessage: null,
          suspensionReason: row.suspension_reason,
          terminationReason: row.termination_reason,
          serverNow: nowIso,
        },
        emittedIncident: null as null | {
          examId: string;
          sessionId: string;
          studentId: string;
          studentProfileId: string;
          eventType: IncidentEventType;
          severity: IncidentSeverity;
          sessionStatus: ExamSessionStatus;
          transitionedToTerminated: boolean;
          serverNow: string;
        },
      };
    }

    const recentRows = await tx.all<{
      event_type: IncidentEventType;
      server_recorded_at: string;
    }>(
      `SELECT event_type, server_recorded_at
       FROM incidents
       WHERE session_id = ? AND server_recorded_at >= ?
       ORDER BY server_recorded_at DESC
       LIMIT 20`,
      row.session_id,
      strikeCutoff
    );

    const recentSamples = recentRows
      .map((r) => ({
        eventType: r.event_type,
        recordedAtMs: Date.parse(r.server_recorded_at),
      }))
      .filter((r) => !Number.isNaN(r.recordedAtMs));

    const suppression = shouldSuppressDuplicateIncident({
      eventType: params.eventType,
      nowMs,
      recentIncidents: recentSamples,
    });

    if (suppression.suppress) {
      return {
        result: {
          recorded: false,
          deduplicated: true,
          incidentId: null,
          action: 'ignored' as const,
          sessionStatus: row.status,
          penaltyCount: currentPenaltyCount,
          warningThreshold: policy.warningThreshold,
          suspendThreshold: policy.suspendThreshold,
          warningMessage: null,
          suspensionReason: row.suspension_reason,
          terminationReason: row.termination_reason,
          serverNow: nowIso,
        },
        emittedIncident: null,
      };
    }

    const severity = defaultSeverityForIncident(params.eventType);
    const incidentId = crypto.randomUUID();
    const sanitizedMetadata = params.metadata ? { ...params.metadata } : {};

    await tx.run(
      `INSERT INTO incidents (
         id, session_id, exam_id, student_id, event_type, severity,
         metadata_json, server_recorded_at, review_status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      incidentId,
      row.session_id,
      row.exam_id,
      row.student_id,
      params.eventType,
      severity,
      JSON.stringify(sanitizedMetadata),
      nowIso
    );

    const nextPenaltyCount = currentPenaltyCount + (isPenaltyIncidentType(params.eventType) ? 1 : 0);
    const evaluation = evaluateViolationThreshold({
      eventType: params.eventType,
      nextPenaltyCount,
      policy,
    });

    let nextStatus: ExamSessionStatus = row.status;
    let transitionedToTerminated = false;
    let terminationReason = row.termination_reason;
    let action: RecordIncidentResult['action'] = evaluation.action;

    // Leaving fullscreen (or hiding the document) ends the attempt immediately.
    // The candidate must obtain a fresh teacher QR authorization to try again.
    if (isTerminationIncidentType(params.eventType)) {
      terminationReason =
        params.eventType === 'FULLSCREEN_EXIT'
          ? 'Examination closed automatically because fullscreen mode was exited. A new invigilator QR authorization is required to retry.'
          : 'Examination closed automatically because the examination window was hidden or switched away from. A new invigilator QR authorization is required to retry.';

      const updateRes = await tx.run(
        `UPDATE exam_sessions
         SET status = 'TERMINATED',
             terminated_at = ?,
             termination_reason = ?,
             updated_at = ?
         WHERE id = ? AND status = 'IN_PROGRESS'`,
        nowIso,
        terminationReason,
        nowIso,
        row.session_id
      );

      if (Number(updateRes.changes) === 1) {
        nextStatus = 'TERMINATED';
        transitionedToTerminated = true;
        action = 'terminated';
        await writeAuditLog(tx, {
          actorProfileId: params.actorProfileId,
          action: 'STUDENT_SESSION_AUTO_TERMINATE',
          entityType: 'exam_session',
          entityId: row.session_id,
          metadata: {
            examId: row.exam_id,
            studentId: row.student_id,
            incidentId,
            eventType: params.eventType,
            penaltyCount: nextPenaltyCount,
          },
        });
      }
    }

    return {
      result: {
        recorded: true,
        deduplicated: false,
        incidentId,
        action,
        sessionStatus: nextStatus,
        penaltyCount: nextPenaltyCount,
        warningThreshold: policy.warningThreshold,
        suspendThreshold: policy.suspendThreshold,
        warningMessage: evaluation.warningMessage,
        suspensionReason: row.suspension_reason,
        terminationReason,
        serverNow: nowIso,
      },
      emittedIncident: {
        examId: row.exam_id,
        sessionId: row.session_id,
        studentId: row.student_id,
        studentProfileId: row.student_profile_id,
        eventType: params.eventType,
        severity,
        sessionStatus: nextStatus,
        transitionedToTerminated,
        serverNow: nowIso,
      },
    };
  });

  if (txOutcome.emittedIncident && wsHub) {
    const ev = txOutcome.emittedIncident;
    await wsHub.notifyExamTeachers(ev.examId, {
      type: 'incident:recorded',
      examId: ev.examId,
      sessionId: ev.sessionId,
      studentId: ev.studentId,
      eventType: ev.eventType,
      severity: ev.severity,
      sessionStatus: ev.sessionStatus,
      serverNow: ev.serverNow,
    });

    if (ev.transitionedToTerminated) {
      await notifySessionTransition(
        wsHub,
        {
          session_id: ev.sessionId,
          exam_id: ev.examId,
          student_id: ev.studentId,
          student_profile_id: ev.studentProfileId,
        },
        'TERMINATED'
      );
    }
  }

  return txOutcome.result;
}

export async function detectAndRecordStaleHeartbeats(
  db: DbClient,
  wsHub?: ExamWsHub,
  staleThresholdSeconds: number = HEARTBEAT_STALE_SECONDS
): Promise<number> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const activeRows = await db.all<{
    id: string;
    exam_id: string;
    student_id: string;
    last_heartbeat_at: string | null;
    started_at: string | null;
  }>(
    `SELECT id, exam_id, student_id, last_heartbeat_at, started_at
     FROM exam_sessions
     WHERE status = 'IN_PROGRESS'`
  );

  let recordedCount = 0;

  for (const row of activeRows) {
    const referenceIso = row.last_heartbeat_at ?? row.started_at;
    const { heartbeatAgeSeconds, isHeartbeatStale } = computeHeartbeatAge(
      referenceIso,
      nowMs,
      staleThresholdSeconds
    );
    if (!isHeartbeatStale || !referenceIso) {
      continue;
    }

    const existingForGap = await db.get(
      `SELECT 1 AS ok
       FROM incidents
       WHERE session_id = ?
         AND event_type = 'HEARTBEAT_MISSED'
         AND server_recorded_at >= ?
       LIMIT 1`,
      row.id,
      referenceIso
    );

    if (existingForGap) {
      continue;
    }

    await db.run(
      `INSERT INTO incidents (
         id, session_id, exam_id, student_id, event_type, severity,
         metadata_json, server_recorded_at, review_status
       ) VALUES (?, ?, ?, ?, 'HEARTBEAT_MISSED', 'low', ?, ?, 'pending')`,
      crypto.randomUUID(),
      row.id,
      row.exam_id,
      row.student_id,
      JSON.stringify({
        lastHeartbeatAt: row.last_heartbeat_at,
        heartbeatAgeSeconds,
        informationalOnly: true,
      }),
      nowIso
    );

    recordedCount += 1;
    if (wsHub) {
      await wsHub.notifyExamTeachers(row.exam_id, {
        type: 'incident:recorded',
        examId: row.exam_id,
        sessionId: row.id,
        studentId: row.student_id,
        eventType: 'HEARTBEAT_MISSED',
        severity: 'low',
        sessionStatus: 'IN_PROGRESS',
        serverNow: nowIso,
      });
    }
  }

  return recordedCount;
}

export async function getTeacherExamMonitorSnapshot(
  db: DbClient,
  params: { teacherId: string; examId: string }
): Promise<TeacherExamMonitorSnapshot> {
  const examRow = await db.get<{
    id: string;
    title: string;
    subject_name: string;
    subject_code: string | null;
    status: ExamStatus;
    duration_seconds: number;
    available_from: string;
    available_until: string;
    violation_policy_json: unknown;
  }>(
    `SELECT e.id, e.title, s.name AS subject_name, s.code AS subject_code,
            e.status, e.duration_seconds, e.available_from, e.available_until,
            e.violation_policy_json
     FROM exams e
     JOIN subjects s ON s.id = e.subject_id
     WHERE e.id = ?`,
    params.examId
  );

  if (!examRow) {
    throw new DomainError(404, 'Examination not found.');
  }

  const assignment = await db.get<{ can_suspend: number | boolean; can_resume: number | boolean }>(
    `SELECT can_suspend, can_resume
     FROM teacher_exam_assignments
     WHERE teacher_id = ? AND exam_id = ?`,
    params.teacherId,
    params.examId
  );

  if (!assignment) {
    throw new DomainError(403, 'You are not assigned to monitor this examination.');
  }

  await sweepExpiredExamSessions(db);
  await detectAndRecordStaleHeartbeats(db);

  const nowMs = Date.now();
  const serverNow = new Date(nowMs).toISOString();
  const policy = parseViolationPolicy(examRow.violation_policy_json);

  const sessionRows = await db.all<{
    session_id: string;
    student_id: string;
    student_name: string;
    student_number: string;
    batch_name: string | null;
    status: ExamSessionStatus;
    started_at: string | null;
    ends_at: string | null;
    submitted_at: string | null;
    suspended_at: string | null;
    suspension_reason: string | null;
    terminated_at: string | null;
    termination_reason: string | null;
    last_heartbeat_at: string | null;
    resumed_at: string | null;
    created_at: string;
    total_questions: number;
    answered_count: number;
    incident_count: number;
    penalty_incident_count: number;
  }>(
    `SELECT es.id AS session_id, es.student_id,
            p.full_name AS student_name, st.student_number,
            b.name AS batch_name, es.status,
            es.started_at, es.ends_at, es.submitted_at,
            es.suspended_at, es.suspension_reason,
            es.terminated_at, es.termination_reason,
            es.last_heartbeat_at, es.resumed_at, es.created_at,
            (SELECT COUNT(*) FROM attempt_questions aq WHERE aq.session_id = es.id) AS total_questions,
            (SELECT COUNT(*) FROM answers a WHERE a.session_id = es.id) AS answered_count,
            (SELECT COUNT(*) FROM incidents i WHERE i.session_id = es.id) AS incident_count,
            (SELECT COUNT(*)
             FROM incidents i
             WHERE i.session_id = es.id
               AND i.event_type IN ('FULLSCREEN_EXIT', 'PAGE_HIDDEN', 'WINDOW_BLUR')
               AND i.server_recorded_at >= COALESCE(es.resumed_at, es.started_at, es.created_at)) AS penalty_incident_count
     FROM exam_sessions es
     JOIN students st ON st.id = es.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN batches b ON b.id = st.batch_id
     WHERE es.exam_id = ?
     ORDER BY
       CASE es.status
         WHEN 'SUSPENDED' THEN 1
         WHEN 'RESUME_PENDING' THEN 2
         WHEN 'IN_PROGRESS' THEN 3
         WHEN 'AUTHORIZED' THEN 4
         WHEN 'PENDING_AUTHORIZATION' THEN 5
         ELSE 6
       END ASC,
       es.updated_at DESC`,
    params.examId
  );

  const sessions: TeacherMonitorSessionItem[] = sessionRows.map((row) => {
    const hb =
      row.status === 'IN_PROGRESS'
        ? computeHeartbeatAge(row.last_heartbeat_at ?? row.started_at, nowMs)
        : { heartbeatAgeSeconds: null, isHeartbeatStale: false };

    return {
      sessionId: row.session_id,
      studentId: row.student_id,
      studentName: row.student_name,
      studentNumber: row.student_number,
      batchName: row.batch_name,
      status: row.status,
      startedAt: row.started_at,
      endsAt: row.ends_at,
      submittedAt: row.submitted_at,
      suspendedAt: row.suspended_at,
      suspensionReason: row.suspension_reason,
      terminatedAt: row.terminated_at,
      terminationReason: row.termination_reason,
      lastHeartbeatAt: row.last_heartbeat_at,
      heartbeatAgeSeconds: hb.heartbeatAgeSeconds,
      isHeartbeatStale: hb.isHeartbeatStale,
      answeredCount: Number(row.answered_count),
      totalQuestions: Number(row.total_questions),
      incidentCount: Number(row.incident_count),
      penaltyIncidentCount: Number(row.penalty_incident_count),
    };
  });

  const incidentRows = await db.all<{
    id: string;
    session_id: string;
    exam_id: string;
    student_id: string;
    student_name: string;
    student_number: string;
    event_type: IncidentEventType;
    severity: IncidentSeverity;
    metadata_json: unknown;
    server_recorded_at: string;
    review_status: IncidentReviewStatus;
    reviewed_by_name: string | null;
    reviewed_at: string | null;
    review_note: string | null;
  }>(
    `SELECT i.id, i.session_id, i.exam_id, i.student_id,
            p.full_name AS student_name, st.student_number,
            i.event_type, i.severity, i.metadata_json,
            i.server_recorded_at, i.review_status,
            rp.full_name AS reviewed_by_name, i.reviewed_at, i.review_note
     FROM incidents i
     JOIN students st ON st.id = i.student_id
     JOIN profiles p ON p.id = st.profile_id
     LEFT JOIN profiles rp ON rp.id = i.reviewed_by
     WHERE i.exam_id = ?
     ORDER BY i.server_recorded_at DESC
     LIMIT 200`,
    params.examId
  );

  const incidents: TeacherIncidentRecord[] = incidentRows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    examId: row.exam_id,
    studentId: row.student_id,
    studentName: row.student_name,
    studentNumber: row.student_number,
    eventType: row.event_type,
    severity: row.severity,
    metadata: safeParseMetadata(row.metadata_json),
    serverRecordedAt: row.server_recorded_at,
    reviewStatus: row.review_status,
    reviewedByName: row.reviewed_by_name,
    reviewedAt: row.reviewed_at,
    reviewNote: row.review_note,
  }));

  const summary = {
    totalSessions: sessions.length,
    pendingAuthorization: sessions.filter((s) => s.status === 'PENDING_AUTHORIZATION').length,
    authorized: sessions.filter((s) => s.status === 'AUTHORIZED').length,
    inProgress: sessions.filter((s) => s.status === 'IN_PROGRESS').length,
    suspended: sessions.filter(
      (s) => s.status === 'SUSPENDED' || s.status === 'RESUME_PENDING'
    ).length,
    terminated: sessions.filter((s) => s.status === 'TERMINATED').length,
    submitted: sessions.filter(
      (s) => s.status === 'SUBMITTED' || s.status === 'AUTO_SUBMITTED' || s.status === 'EXPIRED'
    ).length,
    staleHeartbeats: sessions.filter((s) => s.isHeartbeatStale).length,
    totalIncidents: incidents.length,
  };

  return {
    exam: {
      id: examRow.id,
      title: examRow.title,
      subjectName: examRow.subject_name,
      subjectCode: examRow.subject_code,
      status: examRow.status,
      durationSeconds: Number(examRow.duration_seconds),
      availableFrom: examRow.available_from,
      availableUntil: examRow.available_until,
      violationPolicy: policy,
      canSuspend: toBool(assignment.can_suspend),
      canResume: toBool(assignment.can_resume),
    },
    summary,
    sessions,
    incidents,
    serverNow,
  };
}

export async function acknowledgeTeacherIncident(
  db: DbClient,
  params: {
    teacherId: string;
    teacherProfileId: string;
    incidentId: string;
    note?: string;
  }
): Promise<TeacherIncidentRecord> {
  return withTransaction(db, async (tx) => {
    const row = await tx.get<{
      id: string;
      session_id: string;
      exam_id: string;
      student_id: string;
      review_status: IncidentReviewStatus;
    }>(
      `SELECT i.id, i.session_id, i.exam_id, i.student_id, i.review_status
       FROM incidents i
       WHERE i.id = ?`,
      params.incidentId
    );

    if (!row) {
      throw new DomainError(404, 'Incident record not found.');
    }

    const assigned = await tx.get(
      `SELECT 1 AS ok
       FROM teacher_exam_assignments
       WHERE teacher_id = ? AND exam_id = ?`,
      params.teacherId,
      row.exam_id
    );

    if (!assigned) {
      throw new DomainError(403, 'You are not assigned to review incidents for this examination.');
    }

    if (row.review_status === 'approved_resume' || row.review_status === 'rejected') {
      throw new DomainError(409, 'This incident has already been resolved.');
    }

    const nowIso = new Date().toISOString();
    const cleanedNote = params.note?.trim() ? params.note.trim() : null;

    await tx.run(
      `UPDATE incidents
       SET review_status = 'acknowledged',
           reviewed_by = ?,
           reviewed_at = ?,
           review_note = COALESCE(?, review_note)
       WHERE id = ?`,
      params.teacherProfileId,
      nowIso,
      cleanedNote,
      row.id
    );

    await writeAuditLog(tx, {
      actorProfileId: params.teacherProfileId,
      action: 'TEACHER_INCIDENT_ACKNOWLEDGE',
      entityType: 'incident',
      entityId: row.id,
      metadata: {
        examId: row.exam_id,
        sessionId: row.session_id,
        studentId: row.student_id,
        reviewNote: cleanedNote,
      },
    });

    const updated = await tx.get<{
      id: string;
      session_id: string;
      exam_id: string;
      student_id: string;
      student_name: string;
      student_number: string;
      event_type: IncidentEventType;
      severity: IncidentSeverity;
      metadata_json: unknown;
      server_recorded_at: string;
      review_status: IncidentReviewStatus;
      reviewed_by_name: string | null;
      reviewed_at: string | null;
      review_note: string | null;
    }>(
      `SELECT i.id, i.session_id, i.exam_id, i.student_id,
              p.full_name AS student_name, st.student_number,
              i.event_type, i.severity, i.metadata_json,
              i.server_recorded_at, i.review_status,
              rp.full_name AS reviewed_by_name, i.reviewed_at, i.review_note
       FROM incidents i
       JOIN students st ON st.id = i.student_id
       JOIN profiles p ON p.id = st.profile_id
       LEFT JOIN profiles rp ON rp.id = i.reviewed_by
       WHERE i.id = ?`,
      row.id
    );

    if (!updated) {
      throw new DomainError(404, 'Incident record not found.');
    }

    return {
      id: updated.id,
      sessionId: updated.session_id,
      examId: updated.exam_id,
      studentId: updated.student_id,
      studentName: updated.student_name,
      studentNumber: updated.student_number,
      eventType: updated.event_type,
      severity: updated.severity,
      metadata: safeParseMetadata(updated.metadata_json),
      serverRecordedAt: updated.server_recorded_at,
      reviewStatus: updated.review_status,
      reviewedByName: updated.reviewed_by_name,
      reviewedAt: updated.reviewed_at,
      reviewNote: updated.review_note,
    };
  });
}
