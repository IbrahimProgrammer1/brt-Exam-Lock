import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import type { WsServerEvent } from '../../shared/types.ts';
import { createApiApp } from '../app.ts';
import { sha256Hex } from '../auth/crypto.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import { attachExamWebSocketServer } from '../ws.ts';

async function startQrTestServer() {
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
    baseUrl,
    wsUrl,
    close: async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function connectAuthenticatedWs(wsUrl: string, token: string): Promise<{
  ws: WebSocket;
  events: WsServerEvent[];
  waitForEvent: (predicate: (evt: WsServerEvent) => boolean, timeoutMs?: number) => Promise<WsServerEvent>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const events: WsServerEvent[] = [];
    const waiters: Array<{
      predicate: (evt: WsServerEvent) => boolean;
      resolve: (evt: WsServerEvent) => void;
    }> = [];

    ws.on('message', (raw) => {
      const evt = JSON.parse(raw.toString()) as WsServerEvent;
      events.push(evt);
      if (evt.type === 'ws:connected') {
        ws.send(JSON.stringify({ type: 'ws:auth', token }));
      } else if (evt.type === 'ws:authenticated') {
        resolve({
          ws,
          events,
          waitForEvent(predicate, timeoutMs = 3000) {
            const existing = events.find(predicate);
            if (existing) return Promise.resolve(existing);
            return new Promise((res, rej) => {
              const timer = setTimeout(() => rej(new Error('Timed out waiting for WS event')), timeoutMs);
              waiters.push({
                predicate,
                resolve: (matched) => {
                  clearTimeout(timer);
                  res(matched);
                },
              });
            });
          },
        });
      }

      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(evt)) {
          const w = waiters[i];
          waiters.splice(i, 1);
          w.resolve(evt);
        }
      }
    });

    ws.on('error', reject);
  });
}

test('Phase 5 QR Check-In & Teacher Scanner: hashed tokens, refresh invalidation, expiry, fallback guard, explicit authorize, WS push, double-redemption race, and reject flow', async () => {
  const srv = await startQrTestServer();

  try {
    // 1. Bootstrap admin + sample teacher & student
    const bootRes = await fetch(`${srv.baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Admin Chief',
        email: 'admin@inst.edu',
        password: 'AdminPassword123!',
        createSampleAccounts: true,
        samplePassword: 'PilotPassword123!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const adminToken = ((await bootRes.json()) as { token: string }).token;

    // Login sample teacher 1 & sample student 1
    const teacher1Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@examlock.local', password: 'PilotPassword123!' }),
    });
    const teacher1Data = (await teacher1Login.json()) as { token: string; user: { teacherId: string } };
    const teacher1Token = teacher1Data.token;
    const teacher1Id = teacher1Data.user.teacherId;

    const student1Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotPassword123!' }),
    });
    const student1Data = (await student1Login.json()) as {
      token: string;
      user: { id: string; studentId: string; batchId: string };
    };
    const student1Token = student1Data.token;
    const batch1Id = student1Data.user.batchId;

    // Create second teacher (unassigned) and second student (unassigned) + third student (in batch1 for concurrent/reject tests)
    const t2Res = await fetch(`${srv.baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Dr. Unassigned',
        email: 't2@inst.edu',
        employeeNumber: 'EMP-992',
        password: 'TeacherPassword123!',
      }),
    });
    assert.equal(t2Res.status, 201);

    const t2Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 't2@inst.edu', password: 'TeacherPassword123!' }),
    });
    const teacher2Token = ((await t2Login.json()) as { token: string }).token;

    const batch2Res = await fetch(`${srv.baseUrl}/api/admin/batches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Cohort B', description: 'Separate batch' }),
    });
    const batch2Id = ((await batch2Res.json()) as { item: { id: string } }).item.id;

    const s2Res = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Unassigned Candidate',
        email: 's2@inst.edu',
        studentNumber: 'STU-9002',
        batchId: batch2Id,
        password: 'StudentPassword123!',
      }),
    });
    assert.equal(s2Res.status, 201);
    const s2Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 's2@inst.edu', password: 'StudentPassword123!' }),
    });
    const student2Token = ((await s2Login.json()) as { token: string }).token;

    const s3Res = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Bilal Ahmed',
        email: 's3@inst.edu',
        studentNumber: 'STU-9003',
        batchId: batch1Id,
        password: 'StudentPassword123!',
      }),
    });
    assert.equal(s3Res.status, 201);
    const s3Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 's3@inst.edu', password: 'StudentPassword123!' }),
    });
    const student3Token = ((await s3Login.json()) as { token: string }).token;

    // 2. Create Subject + Bank + 2 Published MCQs
    const subRes = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Computer Networks', code: 'CS401' }),
    });
    const subjectId = ((await subRes.json()) as { item: { id: string } }).item.id;

    const bankRes = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ subjectId, name: 'Networks Bank', description: 'Midterm pool' }),
    });
    assert.equal(bankRes.status, 201);
    const bankId = ((await bankRes.json()) as { item: { id: string } }).item.id;

    for (let i = 1; i <= 2; i++) {
      const qRes = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionType: 'mcq_single',
          prompt: `Network question ${i}`,
          marks: 5,
          status: 'published',
          options: [
            { optionText: 'Correct', isCorrect: true },
            { optionText: 'Wrong', isCorrect: false },
          ],
        }),
      });
      assert.equal(qRes.status, 201);
    }

    const nowMs = Date.now();
    const fromIso = new Date(nowMs - 5 * 60_000).toISOString();
    const untilIso = new Date(nowMs + 2 * 60 * 60_000).toISOString();

    // Exam A: manual fallback DISABLED initially
    const examARes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Networks Midterm',
        subjectId,
        questionBankId: bankId,
        durationSeconds: 3600,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 5,
        questionsToSelect: 2,
        allowManualQrFallback: false,
      }),
    });
    assert.equal(examARes.status, 201);
    const examAId = ((await examARes.json()) as { item: { id: string } }).item.id;

    // Exam B: second active exam for wrong-exam check & manual fallback enabled
    const examBRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Networks Retake',
        subjectId,
        questionBankId: bankId,
        durationSeconds: 1800,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 5,
        questionsToSelect: 2,
        allowManualQrFallback: true,
      }),
    });
    assert.equal(examBRes.status, 201);
    const examBId = ((await examBRes.json()) as { item: { id: string } }).item.id;

    for (const eId of [examAId, examBId]) {
      const assignRes = await fetch(`${srv.baseUrl}/api/admin/exams/${eId}/assignments`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchIds: [batch1Id],
          studentIds: [],
          teachers: [{ teacherId: teacher1Id, canSuspend: true, canResume: true }],
        }),
      });
      assert.equal(assignRes.status, 200);

      const actRes = await fetch(`${srv.baseUrl}/api/admin/exams/${eId}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      });
      assert.equal(actRes.status, 200);
    }

    // Connect Student 1 and Teacher 1 WebSockets
    const student1Ws = await connectAuthenticatedWs(srv.wsUrl, student1Token);
    const teacher1Ws = await connectAuthenticatedWs(srv.wsUrl, teacher1Token);

    // 3. Unassigned student cannot create check-in
    const unauthCheckIn = await fetch(`${srv.baseUrl}/api/student/check-in/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId: examAId }),
    });
    assert.equal(unauthCheckIn.status, 403);

    // 4. Student 1 creates check-in -> Teacher WS receives checkin:updated; raw token is NOT stored in DB
    const checkInRes = await fetch(`${srv.baseUrl}/api/student/check-in/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId: examAId }),
    });
    assert.equal(checkInRes.status, 201);
    const checkIn1 = ((await checkInRes.json()) as {
      item: { sessionId: string; sessionStatus: string; qrToken: string; allowManualQrFallback: boolean };
    }).item;
    assert.equal(checkIn1.sessionStatus, 'PENDING_AUTHORIZATION');
    assert.equal(checkIn1.allowManualQrFallback, false);
    assert.ok(checkIn1.qrToken.length >= 32);

    const dbTokenRow = (await srv.db.get<{ id: string; token_hash: string }>(
      `SELECT id, token_hash FROM qr_tokens WHERE session_id = ?`,
      checkIn1.sessionId
    ))!;
    assert.equal(dbTokenRow.token_hash, sha256Hex(checkIn1.qrToken));
    assert.notEqual(dbTokenRow.token_hash, checkIn1.qrToken);

    const teacherCheckinEvt = await teacher1Ws.waitForEvent(
      (e) => e.type === 'checkin:updated' && e.sessionId === checkIn1.sessionId
    );
    assert.equal(teacherCheckinEvt.type, 'checkin:updated');

    // 5. Refresh QR invalidates prior token
    const refreshRes = await fetch(`${srv.baseUrl}/api/student/qr/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: checkIn1.sessionId }),
    });
    assert.equal(refreshRes.status, 200);
    const refreshed = ((await refreshRes.json()) as { item: { qrToken: string } }).item;
    assert.notEqual(refreshed.qrToken, checkIn1.qrToken);

    const oldTokenAttempt = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: checkIn1.qrToken, expectedExamId: examAId, entryMethod: 'camera' }),
    });
    assert.equal(oldTokenAttempt.status, 409);
    assert.equal(((await oldTokenAttempt.json()) as { code: string }).code, 'TOKEN_INVALIDATED');

    // 6. Manual entry rejected when allowManualQrFallback is false, camera allowed
    const manualDisabledRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshed.qrToken, expectedExamId: examAId, entryMethod: 'manual' }),
    });
    assert.equal(manualDisabledRes.status, 403);
    assert.equal(((await manualDisabledRes.json()) as { code: string }).code, 'MANUAL_ENTRY_DISABLED');

    // 7. Wrong exam rejected
    const wrongExamRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshed.qrToken, expectedExamId: examBId, entryMethod: 'camera' }),
    });
    assert.equal(wrongExamRes.status, 409);
    assert.equal(((await wrongExamRes.json()) as { code: string }).code, 'WRONG_EXAM');

    // 8. Unassigned teacher rejected
    const unassignedTeacherRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshed.qrToken, expectedExamId: examAId, entryMethod: 'camera' }),
    });
    assert.equal(unassignedTeacherRes.status, 403);
    assert.equal(((await unassignedTeacherRes.json()) as { code: string }).code, 'TEACHER_NOT_ASSIGNED');

    // 9. Validating does NOT auto-authorize; explicit authorize updates DB, prevents reuse, pushes WS
    const validRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshed.qrToken, expectedExamId: examAId, entryMethod: 'camera' }),
    });
    assert.equal(validRes.status, 200);
    const validPayload = ((await validRes.json()) as {
      item: { valid: boolean; sessionStatus: string; student: { fullName: string } };
    }).item;
    assert.equal(validPayload.valid, true);
    assert.equal(validPayload.sessionStatus, 'PENDING_AUTHORIZATION');
    assert.equal(validPayload.student.fullName, 'Amina Tariq');

    const sessBeforeAuth = (await srv.db.get<{ status: string }>(
      `SELECT status FROM exam_sessions WHERE id = ?`,
      checkIn1.sessionId
    ))!;
    assert.equal(sessBeforeAuth.status, 'PENDING_AUTHORIZATION');

    // Simultaneous double-redemption race test on refreshed.qrToken!
    const [race1, race2] = await Promise.all([
      fetch(`${srv.baseUrl}/api/teacher/qr/authorize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: refreshed.qrToken,
          expectedExamId: examAId,
          entryMethod: 'camera',
          decision: 'authorize',
        }),
      }),
      fetch(`${srv.baseUrl}/api/teacher/qr/authorize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: refreshed.qrToken,
          expectedExamId: examAId,
          entryMethod: 'camera',
          decision: 'authorize',
        }),
      }),
    ]);

    const raceStatuses = [race1.status, race2.status].sort();
    assert.deepEqual(raceStatuses, [200, 409]);

    // Student 1 WS receives real-time session:updated AUTHORIZED
    const studentAuthEvt = await student1Ws.waitForEvent(
      (e) => e.type === 'session:updated' && e.status === 'AUTHORIZED'
    );
    assert.equal(studentAuthEvt.type, 'session:updated');
    if (studentAuthEvt.type === 'session:updated') {
      assert.equal(studentAuthEvt.sessionId, checkIn1.sessionId);
      assert.equal(studentAuthEvt.authorizedByName, 'Dr. Nadia Khan');
    }

    // Reusing redeemed token fails
    const reuseRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshed.qrToken, expectedExamId: examAId, entryMethod: 'camera' }),
    });
    assert.equal(reuseRes.status, 409);
    assert.equal(((await reuseRes.json()) as { code: string }).code, 'TOKEN_ALREADY_USED');

    // 10. Expired QR token rejection + manual entry allowed on Exam B + reject flow on Student 3
    const s3CheckInRes = await fetch(`${srv.baseUrl}/api/student/check-in/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student3Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId: examBId }),
    });
    assert.equal(s3CheckInRes.status, 201);
    const s3CheckIn = ((await s3CheckInRes.json()) as {
      item: { sessionId: string; qrToken: string; allowManualQrFallback: boolean };
    }).item;
    assert.equal(s3CheckIn.allowManualQrFallback, true);

    // Force expire s3's current QR token in DB to test 410 TOKEN_EXPIRED
    await srv.db.run(
      `UPDATE qr_tokens SET expires_at = ? WHERE session_id = ? AND redeemed_at IS NULL`,
      new Date(Date.now() - 5000).toISOString(),
      s3CheckIn.sessionId
    );

    const expiredRes = await fetch(`${srv.baseUrl}/api/teacher/qr/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: s3CheckIn.qrToken, expectedExamId: examBId, entryMethod: 'manual' }),
    });
    assert.equal(expiredRes.status, 410);
    assert.equal(((await expiredRes.json()) as { code: string }).code, 'TOKEN_EXPIRED');

    // Student 3 refreshes QR and teacher declines check-in using manual entry
    const s3RefreshRes = await fetch(`${srv.baseUrl}/api/student/qr/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student3Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: s3CheckIn.sessionId }),
    });
    const s3FreshToken = ((await s3RefreshRes.json()) as { item: { qrToken: string } }).item.qrToken;

    const rejectRes = await fetch(`${srv.baseUrl}/api/teacher/qr/authorize`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacher1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: s3FreshToken,
        expectedExamId: examBId,
        entryMethod: 'manual',
        decision: 'reject',
        reason: 'Student ID card missing',
      }),
    });
    assert.equal(rejectRes.status, 200);
    const rejectItem = ((await rejectRes.json()) as { item: { sessionStatus: string } }).item;
    assert.equal(rejectItem.sessionStatus, 'CANCELLED');

    // Verify check-in queue list & audit logs
    const queueRes = await fetch(`${srv.baseUrl}/api/teacher/exams/${examAId}/check-ins`, {
      headers: { Authorization: `Bearer ${teacher1Token}` },
    });
    assert.equal(queueRes.status, 200);
    const queueItems = ((await queueRes.json()) as { items: Array<{ status: string; studentName: string }> }).items;
    assert.equal(queueItems.length, 1);
    assert.equal(queueItems[0].status, 'AUTHORIZED');

    const auditCountRow = (await srv.db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM audit_logs WHERE action IN ('TEACHER_QR_AUTHORIZE', 'TEACHER_QR_REJECT')`
    ))!;
    assert.equal(Number(auditCountRow.c), 2);

    student1Ws.ws.close();
    teacher1Ws.ws.close();
    assert.ok(crypto.randomUUID());
  } finally {
    await srv.close();
  }
});
