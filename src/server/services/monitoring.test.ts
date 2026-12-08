import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import type {
  HeartbeatAckResult,
  RecordIncidentResult,
  StudentExamAttemptState,
  TeacherExamMonitorSnapshot,
  TeacherIncidentRecord,
  WsServerEvent,
} from '../../shared/types.ts';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import { attachExamWebSocketServer } from '../ws.ts';
import { detectAndRecordStaleHeartbeats } from './monitoring.ts';
import {
  computeHeartbeatAge,
  defaultSeverityForIncident,
  evaluateViolationThreshold,
  shouldSuppressDuplicateIncident,
} from './monitoringPolicy.ts';

async function startMonitoringTestServer() {
  const db = createSqliteDatabase(':memory:');
  const server = http.createServer();
  const wsHub = attachExamWebSocketServer(server, db);
  const app = createApiApp(db, wsHub);
  server.on('request', app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const wsUrl = `ws://127.0.0.1:${address.port}/ws`;

  return {
    db,
    wsHub,
    baseUrl,
    wsUrl,
    close: async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function jsonRequest<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

test('monitoringPolicy unit: cooldown, blur-after-hidden suppression, non-penalty isolation, and threshold evaluation', () => {
  const baseMs = 1_700_000_000_000;

  assert.equal(defaultSeverityForIncident('FULLSCREEN_EXIT'), 'high');
  assert.equal(defaultSeverityForIncident('WINDOW_BLUR'), 'medium');
  assert.equal(defaultSeverityForIncident('CONNECTION_INTERRUPTION'), 'low');
  assert.equal(defaultSeverityForIncident('HEARTBEAT_MISSED'), 'low');

  // Cooldown suppresses duplicate PAGE_HIDDEN within 10s
  const sameSuppressed = shouldSuppressDuplicateIncident({
    eventType: 'PAGE_HIDDEN',
    nowMs: baseMs + 5000,
    recentIncidents: [{ eventType: 'PAGE_HIDDEN', recordedAtMs: baseMs }],
  });
  assert.equal(sameSuppressed.suppress, true);

  // WINDOW_BLUR immediately after PAGE_HIDDEN is suppressed (single tab switch)
  const blurSuppressed = shouldSuppressDuplicateIncident({
    eventType: 'WINDOW_BLUR',
    nowMs: baseMs + 2500,
    recentIncidents: [{ eventType: 'PAGE_HIDDEN', recordedAtMs: baseMs }],
  });
  assert.equal(blurSuppressed.suppress, true);

  // Different penalty event (FULLSCREEN_EXIT) is not suppressed as blur-after-hidden
  const fsAllowed = shouldSuppressDuplicateIncident({
    eventType: 'FULLSCREEN_EXIT',
    nowMs: baseMs + 2000,
    recentIncidents: [{ eventType: 'PAGE_HIDDEN', recordedAtMs: baseMs }],
  });
  assert.equal(fsAllowed.suppress, false);

  // Network interruption NEVER warns or closes an attempt regardless of count
  const netEval = evaluateViolationThreshold({
    eventType: 'CONNECTION_INTERRUPTION',
    nextPenaltyCount: 5,
    policy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
  });
  assert.equal(netEval.action, 'logged');
  assert.equal(netEval.warningMessage, null);

  // Penalty 1 warns; later penalties keep warning because the threshold evaluator
  // no longer auto-suspends — lockdown incidents close the attempt directly.
  const warnEval = evaluateViolationThreshold({
    eventType: 'WINDOW_BLUR',
    nextPenaltyCount: 1,
    policy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
  });
  assert.equal(warnEval.action, 'warned');
  assert.ok(warnEval.warningMessage?.includes('1/2'));

  const secondWarnEval = evaluateViolationThreshold({
    eventType: 'WINDOW_BLUR',
    nextPenaltyCount: 2,
    policy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
  });
  assert.equal(secondWarnEval.action, 'warned');
  assert.ok(secondWarnEval.warningMessage?.includes('2/2'));

  // Heartbeat age & >45s staleness check
  const fresh = computeHeartbeatAge('2026-06-01T10:00:30.000Z', Date.parse('2026-06-01T10:01:00.000Z'));
  assert.equal(fresh.heartbeatAgeSeconds, 30);
  assert.equal(fresh.isHeartbeatStale, false);

  const stale = computeHeartbeatAge('2026-06-01T10:00:00.000Z', Date.parse('2026-06-01T10:01:00.000Z'));
  assert.equal(stale.heartbeatAgeSeconds, 60);
  assert.equal(stale.isHeartbeatStale, true);
});

test('monitoring API & WS: heartbeats, incident deduplication, non-penalty network logs, lockdown termination, stale detection, and teacher acknowledge', async () => {
  const ctx = await startMonitoringTestServer();

  try {
    // 1. Bootstrap admin
    const bootRes = await jsonRequest<{ token: string }>(ctx.baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      body: {
        fullName: 'Monitoring Admin',
        email: 'admin@monitor.test',
        password: 'Password123!',
      },
    });
    assert.equal(bootRes.status, 201);
    const adminToken = bootRes.data.token;

    // 2. Create academic metadata, teachers (assigned & unassigned), and 2 students
    const batchRes = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/batches', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Mon Batch A', description: 'Batch' },
    });
    const subjectRes = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/subjects', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Operating Systems', code: 'CS301', description: 'OS' },
    });

    const teacher1Res = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/teachers', {
      method: 'POST',
      token: adminToken,
      body: {
        fullName: 'Invigilator One',
        email: 'invigilator1@monitor.test',
        password: 'Password123!',
        employeeNumber: 'EMP-101',
      },
    });
    const teacher2Res = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/teachers', {
      method: 'POST',
      token: adminToken,
      body: {
        fullName: 'Unassigned Teacher',
        email: 'invigilator2@monitor.test',
        password: 'Password123!',
        employeeNumber: 'EMP-102',
      },
    });

    const student1Res = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/students', {
      method: 'POST',
      token: adminToken,
      body: {
        fullName: 'Alice Candidate',
        email: 'alice@monitor.test',
        password: 'Password123!',
        studentNumber: 'STU-M1',
        batchId: batchRes.data.item.id,
      },
    });
    await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/students', {
      method: 'POST',
      token: adminToken,
      body: {
        fullName: 'Bob Peer',
        email: 'bob@monitor.test',
        password: 'Password123!',
        studentNumber: 'STU-M2',
        batchId: batchRes.data.item.id,
      },
    });

    // 3. Create question bank + 2 published questions
    const bankRes = await jsonRequest<{ item: { id: string } }>(
      ctx.baseUrl,
      '/api/admin/question-banks',
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'OS Bank', subjectId: subjectRes.data.item.id, description: 'OS Qs' },
      }
    );
    const bankId = bankRes.data.item.id;

    for (let i = 1; i <= 2; i += 1) {
      const qRes = await jsonRequest<{ item: { id: string } }>(
        ctx.baseUrl,
        `/api/admin/question-banks/${bankId}/questions`,
        {
          method: 'POST',
          token: adminToken,
          body: {
            questionType: 'mcq_single',
            topic: 'Processes',
            prompt: `OS Question ${i}`,
            difficulty: 'easy',
            marks: 5,
            negativeMarks: 0,
            shuffleOptions: false,
            status: 'published',
            options: [
              { optionText: 'Correct', isCorrect: true },
              { optionText: 'Wrong', isCorrect: false },
            ],
          },
        }
      );
      assert.equal(qRes.status, 201);
    }

    // 4. Create exam with warn=1, suspend=2, assign batch + teacher1, and activate
    const now = Date.now();
    const examRes = await jsonRequest<{ item: { id: string } }>(ctx.baseUrl, '/api/admin/exams', {
      method: 'POST',
      token: adminToken,
      body: {
        title: 'OS Mid-Term Live Monitored',
        description: 'Monitored test',
        instructions: 'Stay on exam tab',
        subjectId: subjectRes.data.item.id,
        questionBankId: bankId,
        durationSeconds: 1800,
        availableFrom: new Date(now - 10 * 60_000).toISOString(),
        availableUntil: new Date(now + 60 * 60_000).toISOString(),
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 2,
        randomizeQuestions: false,
        randomizeOptions: false,
        allowPreviousNavigation: true,
        allowManualQrFallback: true,
        violationPolicy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
      },
    });
    assert.equal(examRes.status, 201);
    const examId = examRes.data.item.id;

    const assignRes = await jsonRequest(ctx.baseUrl, `/api/admin/exams/${examId}/assignments`, {
      method: 'PUT',
      token: adminToken,
      body: {
        batchIds: [batchRes.data.item.id],
        studentIds: [],
        teachers: [{ teacherId: teacher1Res.data.item.id, canSuspend: true, canResume: true }],
      },
    });
    assert.equal(assignRes.status, 200);

    const activateRes = await jsonRequest(ctx.baseUrl, `/api/admin/exams/${examId}/status`, {
      method: 'POST',
      token: adminToken,
      body: { status: 'active' },
    });
    assert.equal(activateRes.status, 200);

    // 5. Log in users
    const teacher1Login = await jsonRequest<{ token: string }>(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'invigilator1@monitor.test', password: 'Password123!' },
    });
    const teacher2Login = await jsonRequest<{ token: string }>(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'invigilator2@monitor.test', password: 'Password123!' },
    });
    const student1Login = await jsonRequest<{ token: string }>(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@monitor.test', password: 'Password123!' },
    });
    const student2Login = await jsonRequest<{ token: string }>(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'bob@monitor.test', password: 'Password123!' },
    });

    const t1Token = teacher1Login.data.token;
    const t2Token = teacher2Login.data.token;
    const s1Token = student1Login.data.token;
    const s2Token = student2Login.data.token;

    // 6. Connect teacher1 WS to listen for real-time monitoring events
    const wsEvents: WsServerEvent[] = [];
    const teacherWs = new WebSocket(ctx.wsUrl);
    await new Promise<void>((resolve, reject) => {
      teacherWs.once('open', () => {
        teacherWs.send(JSON.stringify({ type: 'ws:auth', token: t1Token }));
      });
      teacherWs.on('message', (raw) => {
        const ev = JSON.parse(raw.toString()) as WsServerEvent;
        wsEvents.push(ev);
        if (ev.type === 'ws:authenticated') resolve();
      });
      teacherWs.once('error', reject);
    });

    // 7. Student 1 check-in -> Teacher 1 QR authorize -> Student 1 start -> save answer on Q1
    const checkInRes = await jsonRequest<{ item: { sessionId: string; qrToken: string } }>(
      ctx.baseUrl,
      '/api/student/check-in/create',
      { method: 'POST', token: s1Token, body: { examId } }
    );
    assert.equal(checkInRes.status, 201);
    const { sessionId, qrToken } = checkInRes.data.item;

    const valRes = await jsonRequest<{ item: { tokenId: string } }>(
      ctx.baseUrl,
      '/api/teacher/qr/validate',
      {
        method: 'POST',
        token: t1Token,
        body: { token: qrToken, expectedExamId: examId, entryMethod: 'manual' },
      }
    );
    assert.equal(valRes.status, 200);

    const authRes = await jsonRequest(ctx.baseUrl, '/api/teacher/qr/authorize', {
      method: 'POST',
      token: t1Token,
      body: {
        token: qrToken,
        expectedExamId: examId,
        entryMethod: 'manual',
        decision: 'authorize',
      },
    });
    assert.equal(authRes.status, 200);

    const startRes = await jsonRequest<{ item: StudentExamAttemptState }>(
      ctx.baseUrl,
      `/api/exams/${examId}/start`,
      { method: 'POST', token: s1Token }
    );
    assert.equal(startRes.status, 200);
    assert.equal(startRes.data.item.warningThreshold, 1);
    assert.equal(startRes.data.item.suspendThreshold, 2);
    assert.equal(startRes.data.item.activePenaltyCount, 0);
    const originalEndsAt = startRes.data.item.endsAt;
    const firstQ = startRes.data.item.questions[0]!;

    const saveAnsRes = await jsonRequest(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/answers/${firstQ.id}`,
      {
        method: 'PUT',
        token: s1Token,
        body: { selectedOptionId: firstQ.options[0]!.id, expectedVersion: 0 },
      }
    );
    assert.equal(saveAnsRes.status, 200);

    // 8. Cross-student security check (Student 2 blocked from Alice's heartbeat & incidents)
    const crossHb = await jsonRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/heartbeat`,
      { method: 'POST', token: s2Token }
    );
    assert.equal(crossHb.status, 403);

    const crossInc = await jsonRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      {
        method: 'POST',
        token: s2Token,
        body: { eventType: 'PAGE_HIDDEN' },
      }
    );
    assert.equal(crossInc.status, 403);

    // 9. Reject spoofed teacher/system event types from student endpoint
    const spoofRes = await jsonRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      {
        method: 'POST',
        token: s1Token,
        body: { eventType: 'MANUAL_TEACHER_FLAG' },
      }
    );
    assert.equal(spoofRes.status, 400);

    // 10. Heartbeat succeeds and pushes WS monitor:heartbeat
    const hbRes = await jsonRequest<{ item: HeartbeatAckResult }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/heartbeat`,
      { method: 'POST', token: s1Token }
    );
    assert.equal(hbRes.status, 200);
    assert.equal(hbRes.data.item.status, 'IN_PROGRESS');
    assert.ok(hbRes.data.item.lastHeartbeatAt);

    // 11. Connection interruption logs cleanly without warning/suspending
    const netDropRes = await jsonRequest<{ item: RecordIncidentResult }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      {
        method: 'POST',
        token: s1Token,
        body: { eventType: 'CONNECTION_INTERRUPTION', metadata: { durationMs: 3200 } },
      }
    );
    assert.equal(netDropRes.status, 201);
    assert.equal(netDropRes.data.item.recorded, true);
    assert.equal(netDropRes.data.item.action, 'logged');
    assert.equal(netDropRes.data.item.penaltyCount, 0);
    assert.equal(netDropRes.data.item.sessionStatus, 'IN_PROGRESS');

    // 12. First penalty incident (WINDOW_BLUR) -> triggers Warning (1/2) and stays live
    const warnRes = await jsonRequest<{ item: RecordIncidentResult }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      {
        method: 'POST',
        token: s1Token,
        body: { eventType: 'WINDOW_BLUR' },
      }
    );
    assert.equal(warnRes.status, 201);
    assert.equal(warnRes.data.item.recorded, true);
    assert.equal(warnRes.data.item.action, 'warned');
    assert.equal(warnRes.data.item.penaltyCount, 1);
    assert.equal(warnRes.data.item.sessionStatus, 'IN_PROGRESS');
    assert.ok(warnRes.data.item.warningMessage);

    // 13. Duplicate WINDOW_BLUR inside the cooldown is deduplicated/suppressed
    const dupBlur = await jsonRequest<{ item: RecordIncidentResult }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      { method: 'POST', token: s1Token, body: { eventType: 'WINDOW_BLUR' } }
    );
    assert.equal(dupBlur.status, 200);
    assert.equal(dupBlur.data.item.recorded, false);
    assert.equal(dupBlur.data.item.deduplicated, true);
    assert.equal(dupBlur.data.item.penaltyCount, 1);

    // 14. PAGE_HIDDEN terminates the attempt immediately (no suspension path)
    const terminateRes = await jsonRequest<{ item: RecordIncidentResult }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/incidents`,
      {
        method: 'POST',
        token: s1Token,
        body: { eventType: 'PAGE_HIDDEN', metadata: { trigger: 'visibilitychange' } },
      }
    );
    assert.equal(terminateRes.status, 201);
    assert.equal(terminateRes.data.item.recorded, true);
    assert.equal(terminateRes.data.item.action, 'terminated');
    assert.equal(terminateRes.data.item.sessionStatus, 'TERMINATED');
    assert.equal(terminateRes.data.item.penaltyCount, 2);
    assert.ok(terminateRes.data.item.terminationReason?.includes('closed automatically'));

    // Verify edits locked with 409 and saved answer + original endsAt preserved
    const lockedSave = await jsonRequest<{ error: string; code: string }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}/answers/${firstQ.id}`,
      {
        method: 'PUT',
        token: s1Token,
        body: { selectedOptionId: firstQ.options[1]!.id, expectedVersion: 1 },
      }
    );
    assert.equal(lockedSave.status, 409);
    assert.equal(lockedSave.data.code, 'SESSION_CLOSED');

    const getAttemptRes = await jsonRequest<{ item: StudentExamAttemptState }>(
      ctx.baseUrl,
      `/api/sessions/${sessionId}`,
      { token: s1Token }
    );
    assert.equal(getAttemptRes.status, 200);
    assert.equal(getAttemptRes.data.item.status, 'TERMINATED');
    assert.ok(getAttemptRes.data.item.terminationReason);
    assert.equal(getAttemptRes.data.item.endsAt, originalEndsAt);
    assert.equal(
      getAttemptRes.data.item.answers[firstQ.id]?.answer.selectedOptionId,
      firstQ.options[0]!.id
    );

    // Allow WS queue to flush
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(wsEvents.some((e) => e.type === 'monitor:heartbeat' && e.sessionId === sessionId));
    assert.ok(
      wsEvents.some(
        (e) =>
          e.type === 'incident:recorded' &&
          e.eventType === 'PAGE_HIDDEN' &&
          e.sessionStatus === 'TERMINATED'
      )
    );
    assert.ok(
      wsEvents.some(
        (e) =>
          e.type === 'checkin:updated' && e.sessionId === sessionId && e.status === 'TERMINATED'
      )
    );
    teacherWs.close();

    // 15. Unassigned teacher blocked from monitor & incident acknowledgement
    const unassignedMonitor = await jsonRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/teacher/exams/${examId}/monitor`,
      { token: t2Token }
    );
    assert.equal(unassignedMonitor.status, 403);

    // 16. Assigned teacher fetches monitor snapshot & acknowledges an incident
    const monitorRes = await jsonRequest<{ item: TeacherExamMonitorSnapshot }>(
      ctx.baseUrl,
      `/api/teacher/exams/${examId}/monitor`,
      { token: t1Token }
    );
    assert.equal(monitorRes.status, 200);
    assert.equal(monitorRes.data.item.summary.terminated, 1);
    assert.equal(monitorRes.data.item.summary.suspended, 0);
    assert.equal(monitorRes.data.item.summary.inProgress, 0);
    assert.equal(monitorRes.data.item.summary.totalIncidents, 3);
    assert.equal(monitorRes.data.item.sessions[0]?.penaltyIncidentCount, 2);
    assert.equal(monitorRes.data.item.sessions[0]?.incidentCount, 3);
    assert.equal(monitorRes.data.item.sessions[0]?.status, 'TERMINATED');
    assert.ok(monitorRes.data.item.sessions[0]?.terminatedAt);
    assert.ok(monitorRes.data.item.sessions[0]?.terminationReason);

    const targetIncident = monitorRes.data.item.incidents.find(
      (i) => i.eventType === 'PAGE_HIDDEN'
    )!;
    const unassignedAck = await jsonRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/teacher/incidents/${targetIncident.id}/acknowledge`,
      { method: 'POST', token: t2Token, body: { note: 'Unauthorized' } }
    );
    assert.equal(unassignedAck.status, 403);

    const ackRes = await jsonRequest<{ item: TeacherIncidentRecord }>(
      ctx.baseUrl,
      `/api/teacher/incidents/${targetIncident.id}/acknowledge`,
      {
        method: 'POST',
        token: t1Token,
        body: { note: 'Verified student left the exam window; attempt closed automatically.' },
      }
    );
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.data.item.reviewStatus, 'acknowledged');
    assert.equal(ackRes.data.item.reviewedByName, 'Invigilator One');

    // 17. Stale heartbeat detection on Bob's active IN_PROGRESS session (backdated >60s)
    const bobCheckIn = await jsonRequest<{ item: { sessionId: string; qrToken: string } }>(
      ctx.baseUrl,
      '/api/student/check-in/create',
      { method: 'POST', token: s2Token, body: { examId } }
    );
    assert.equal(bobCheckIn.status, 201);
    const bobAuth = await jsonRequest(ctx.baseUrl, '/api/teacher/qr/authorize', {
      method: 'POST',
      token: t1Token,
      body: {
        token: bobCheckIn.data.item.qrToken,
        expectedExamId: examId,
        entryMethod: 'manual',
        decision: 'authorize',
      },
    });
    assert.equal(bobAuth.status, 200);
    const bobStart = await jsonRequest(ctx.baseUrl, `/api/exams/${examId}/start`, {
      method: 'POST',
      token: s2Token,
    });
    assert.equal(bobStart.status, 200);

    const staleTimeIso = new Date(Date.now() - 90_000).toISOString();
    await ctx.db.run(
      `UPDATE exam_sessions SET last_heartbeat_at = ? WHERE id = ?`,
      staleTimeIso,
      bobCheckIn.data.item.sessionId
    );

    const staleCountFirst = await detectAndRecordStaleHeartbeats(ctx.db, ctx.wsHub);
    assert.equal(staleCountFirst, 1);
    const staleCountDup = await detectAndRecordStaleHeartbeats(ctx.db, ctx.wsHub);
    assert.equal(staleCountDup, 0);

    const monitorAfterStale = await jsonRequest<{ item: TeacherExamMonitorSnapshot }>(
      ctx.baseUrl,
      `/api/teacher/exams/${examId}/monitor`,
      { token: t1Token }
    );
    assert.equal(monitorAfterStale.data.item.summary.staleHeartbeats, 1);
    const bobMonitorRow = monitorAfterStale.data.item.sessions.find(
      (s) => s.studentId !== student1Res.data.item.id
    )!;
    assert.equal(bobMonitorRow.status, 'IN_PROGRESS');
    assert.equal(bobMonitorRow.isHeartbeatStale, true);
    assert.equal(bobMonitorRow.penaltyIncidentCount, 0);

    const auditCount = (
      await ctx.db.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM audit_logs
         WHERE action IN ('STUDENT_SESSION_AUTO_TERMINATE', 'TEACHER_INCIDENT_ACKNOWLEDGE')`
      )
    )!.c;
    assert.equal(Number(auditCount), 2);

    // 18. A terminated candidate may retry only after a fresh teacher QR scan.
    const retryCheckIn = await jsonRequest<{ item: { sessionId: string; qrToken: string } }>(
      ctx.baseUrl,
      '/api/student/check-in/create',
      { method: 'POST', token: s1Token, body: { examId } }
    );
    assert.equal(retryCheckIn.status, 201);
    assert.notEqual(retryCheckIn.data.item.sessionId, sessionId);

    const prematureStart = await jsonRequest<{ code: string }>(
      ctx.baseUrl,
      `/api/exams/${examId}/start`,
      { method: 'POST', token: s1Token }
    );
    assert.equal(prematureStart.status, 403);
    assert.equal(prematureStart.data.code, 'QR_AUTHORIZATION_REQUIRED');

    const retryAuth = await jsonRequest(ctx.baseUrl, '/api/teacher/qr/authorize', {
      method: 'POST',
      token: t1Token,
      body: {
        token: retryCheckIn.data.item.qrToken,
        expectedExamId: examId,
        entryMethod: 'manual',
        decision: 'authorize',
      },
    });
    assert.equal(retryAuth.status, 200);

    const retryStart = await jsonRequest<{ item: StudentExamAttemptState }>(
      ctx.baseUrl,
      `/api/exams/${examId}/start`,
      { method: 'POST', token: s1Token }
    );
    assert.equal(retryStart.status, 200);
    assert.equal(retryStart.data.item.status, 'IN_PROGRESS');
    assert.equal(retryStart.data.item.sessionId, retryCheckIn.data.item.sessionId);
    assert.equal(retryStart.data.item.activePenaltyCount, 0);

    const retryMonitor = await jsonRequest<{ item: TeacherExamMonitorSnapshot }>(
      ctx.baseUrl,
      `/api/teacher/exams/${examId}/monitor`,
      { token: t1Token }
    );
    assert.equal(retryMonitor.data.item.summary.terminated, 1);
    assert.equal(retryMonitor.data.item.summary.inProgress, 2);
  } finally {
    await ctx.close();
  }
});
