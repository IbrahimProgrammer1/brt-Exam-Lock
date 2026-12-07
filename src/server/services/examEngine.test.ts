import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { AnswerPayload, QuestionRecord, StudentExamAttemptState } from '../../shared/types.ts';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import { attachExamWebSocketServer } from '../ws.ts';
import { sweepExpiredExamSessions } from './examEngine.ts';
import {
  computeAuthoritativeEndsAt,
  scoreObjectiveAttempt,
  selectAndOrderQuestionsForAttempt,
} from './examScoring.ts';

async function startExamTestServer() {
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

  return {
    db,
    wsHub,
    baseUrl,
    close: async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeMcqSingle(id: string, marks: number, negativeMarks: number): QuestionRecord {
  return {
    id,
    questionBankId: 'bank-1',
    questionType: 'mcq_single',
    topic: 'Algorithms',
    prompt: `Prompt ${id}`,
    codeBlock: null,
    mediaUrl: null,
    difficulty: 'medium',
    marks,
    negativeMarks,
    shuffleOptions: true,
    content: {},
    correctAnswer: { optionIds: [`${id}-a`] },
    explanation: 'Because A is correct.',
    status: 'published',
    options: [
      { id: `${id}-a`, optionText: 'Option A', optionOrder: 1, isCorrect: true },
      { id: `${id}-b`, optionText: 'Option B', optionOrder: 2, isCorrect: false },
      { id: `${id}-c`, optionText: 'Option C', optionOrder: 3, isCorrect: false },
    ],
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeMcqMulti(
  id: string,
  marks: number,
  negativeMarks: number,
  mode: 'exact_match' | 'partial_credit'
): QuestionRecord {
  return {
    id,
    questionBankId: 'bank-1',
    questionType: 'mcq_multi',
    topic: 'Systems',
    prompt: `Multi ${id}`,
    codeBlock: null,
    mediaUrl: null,
    difficulty: 'hard',
    marks,
    negativeMarks,
    shuffleOptions: true,
    content: { multiSelectScoring: mode },
    correctAnswer: { optionIds: [`${id}-a`, `${id}-b`] },
    explanation: null,
    status: 'published',
    options: [
      { id: `${id}-a`, optionText: 'Opt 1', optionOrder: 1, isCorrect: true },
      { id: `${id}-b`, optionText: 'Opt 2', optionOrder: 2, isCorrect: true },
      { id: `${id}-c`, optionText: 'Opt 3', optionOrder: 3, isCorrect: false },
    ],
    createdBy: null,
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
}

test('examScoring unit: authoritative deadline clamping respects available_until', () => {
  const startedMs = Date.parse('2026-06-01T10:00:00.000Z');
  const capped = computeAuthoritativeEndsAt(startedMs, 3600, '2026-06-01T10:25:00.000Z');
  assert.equal(capped, '2026-06-01T10:25:00.000Z');

  const uncapped = computeAuthoritativeEndsAt(startedMs, 1800, '2026-06-01T12:00:00.000Z');
  assert.equal(uncapped, '2026-06-01T10:30:00.000Z');
});

test('examScoring unit: objective MCQ single, multi exact_match, multi partial_credit, negative marks, and pending_review', () => {
  const q1 = makeMcqSingle('q1', 4, 1);
  const q2 = makeMcqMulti('q2', 4, 1, 'exact_match');
  const q3 = makeMcqMulti('q3', 4, 0, 'partial_credit');

  const answers = new Map<string, AnswerPayload>([
    ['q1', { selectedOptionId: 'q1-a' }], // +4
    ['q2', { selectedOptionIds: ['q2-a'] }], // exact_match mismatch -> -1
    ['q3', { selectedOptionIds: ['q3-a'] }], // 1 of 2 correct, 0 wrong -> +2
  ]);

  const result = scoreObjectiveAttempt({
    questions: [
      { question: q1, attemptMarks: 4 },
      { question: q2, attemptMarks: 4 },
      { question: q3, attemptMarks: 4 },
    ],
    answersByQuestionId: answers,
    passingMarks: 5,
  });

  assert.equal(result.objectiveMarks, 5);
  assert.equal(result.descriptiveMarks, 0);
  assert.equal(result.totalMarks, 5);
  assert.equal(result.resultStatus, 'passed');
  assert.equal(result.answeredCount, 3);

  // Add a descriptive question -> pending_review regardless of objective score
  const q4: QuestionRecord = {
    ...makeMcqSingle('q4', 5, 0),
    questionType: 'short_text',
    options: [],
    correctAnswer: { referenceAnswer: 'O(log n)', caseSensitive: false },
  };
  const pendingResult = scoreObjectiveAttempt({
    questions: [
      { question: q1, attemptMarks: 4 },
      { question: q4, attemptMarks: 5 },
    ],
    answersByQuestionId: new Map([['q1', { selectedOptionId: 'q1-b' }]]), // -1 clamped to 0
    passingMarks: 1,
  });
  assert.equal(pendingResult.objectiveMarks, 0);
  assert.equal(pendingResult.descriptiveMarks, null);
  assert.equal(pendingResult.resultStatus, 'pending_review');
});

test('examScoring unit: question selection respects count & preserves option sets', () => {
  const q1 = makeMcqSingle('q1', 2, 0);
  const q2 = makeMcqSingle('q2', 2, 0);
  const q3 = makeMcqSingle('q3', 2, 0);

  const selected = selectAndOrderQuestionsForAttempt({
    publishedQuestions: [q1, q2, q3],
    questionsToSelect: 2,
    randomizeQuestions: true,
    randomizeOptions: true,
  });
  assert.equal(selected.length, 2);
  assert.equal(selected[0]!.displayOrder, 1);
  assert.equal(selected[1]!.displayOrder, 2);
  assert.equal(selected[0]!.optionOrderIds.length, 3);
});

test('Phase 6 Exam Engine API integration: start gating, refresh persistence, answer isolation, versioned autosave, deadline auto-submit, and idempotent submit + grading', async () => {
  const srv = await startExamTestServer();

  try {
    // 1. Bootstrap + logins
    const bootRes = await fetch(`${srv.baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Exam Admin',
        email: 'admin@inst.edu',
        password: 'AdminPassword123!',
        createSampleAccounts: true,
        samplePassword: 'PilotPassword123!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const adminToken = ((await bootRes.json()) as { token: string }).token;

    // Create a second student to test cross-student session isolation
    const stud2Res = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fullName: 'Second Student',
        email: 'student2@inst.edu',
        studentNumber: 'STU-9002',
        password: 'PilotPassword123!',
      }),
    });
    assert.equal(stud2Res.status, 201);

    const teacherLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@examlock.local', password: 'PilotPassword123!' }),
    });
    const teacherData = (await teacherLogin.json()) as { token: string; user: { teacherId: string } };

    const student1Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotPassword123!' }),
    });
    const student1Data = (await student1Login.json()) as { token: string; user: { studentId: string } };

    const student2Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student2@inst.edu', password: 'PilotPassword123!' }),
    });
    const student2Data = (await student2Login.json()) as { token: string; user: { studentId: string } };

    // 2. Setup Subject, Question Bank, and 3 published objective MCQs
    const subjRes = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Distributed Systems', code: 'CS401' }),
    });
    const subjectId = ((await subjRes.json()) as { item: { id: string } }).item.id;

    const bankRes = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CS401 Bank', subjectId }),
    });
    const bankId = ((await bankRes.json()) as { item: { id: string } }).item.id;

    const qIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const qRes = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionType: 'mcq_single',
          topic: 'Consensus',
          prompt: `Question ${i}: Which protocol guarantees consensus?`,
          marks: 4,
          negativeMarks: 1,
          shuffleOptions: true,
          explanation: `Secret explanation ${i}`,
          status: 'published',
          options: [
            { optionText: `Correct Answer ${i}`, isCorrect: true },
            { optionText: `Distractor A ${i}`, isCorrect: false },
            { optionText: `Distractor B ${i}`, isCorrect: false },
          ],
        }),
      });
      assert.equal(qRes.status, 201);
      qIds.push(((await qRes.json()) as { item: { id: string } }).item.id);
    }

    // 3. Create & activate exam selecting 2 of 3 questions
    const now = Date.now();
    const examRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'CS401 Midterm',
        instructions: 'Answer carefully.',
        subjectId,
        questionBankId: bankId,
        durationSeconds: 1800,
        availableFrom: new Date(now - 5 * 60_000).toISOString(),
        availableUntil: new Date(now + 60 * 60_000).toISOString(),
        totalMarks: 8,
        passingMarks: 4,
        questionsToSelect: 2,
        randomizeQuestions: true,
        randomizeOptions: true,
        allowPreviousNavigation: false,
        allowManualQrFallback: true,
      }),
    });
    assert.equal(examRes.status, 201);
    const examId = ((await examRes.json()) as { item: { id: string } }).item.id;

    const assignRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/assignments`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batchIds: [],
        studentIds: [student1Data.user.studentId, student2Data.user.studentId],
        teachers: [{ teacherId: teacherData.user.teacherId, canSuspend: true, canResume: true }],
      }),
    });
    assert.equal(assignRes.status, 200);

    const activateRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(activateRes.status, 200);

    // 4. Cannot start BEFORE QR authorization
    const unauthStartRes = await fetch(`${srv.baseUrl}/api/exams/${examId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Data.token}` },
    });
    assert.equal(unauthStartRes.status, 403);

    // 5. QR Check-in + Teacher Authorization
    const checkInRes = await fetch(`${srv.baseUrl}/api/student/check-in/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Data.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId }),
    });
    assert.equal(checkInRes.status, 201);
    const qrToken = ((await checkInRes.json()) as { item: { qrToken: string } }).item.qrToken;

    // Still PENDING_AUTHORIZATION -> cannot start yet
    const pendingStartRes = await fetch(`${srv.baseUrl}/api/exams/${examId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Data.token}` },
    });
    assert.equal(pendingStartRes.status, 403);

    const authQrRes = await fetch(`${srv.baseUrl}/api/teacher/qr/authorize`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherData.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: qrToken, entryMethod: 'manual', decision: 'authorize' }),
    });
    assert.equal(authQrRes.status, 200);

    // 6. Start Exam -> verifies selection count, stripped keys, and server deadline
    const startRes = await fetch(`${srv.baseUrl}/api/exams/${examId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Data.token}` },
    });
    assert.equal(startRes.status, 200);
    const attempt1 = ((await startRes.json()) as { item: StudentExamAttemptState }).item;

    assert.equal(attempt1.status, 'IN_PROGRESS');
    assert.equal(attempt1.questions.length, 2);
    assert.equal(attempt1.allowPreviousNavigation, false);

    // Verify ZERO answer-key leakage
    const serializedAttempt = JSON.stringify(attempt1);
    assert.equal(serializedAttempt.includes('isCorrect'), false);
    assert.equal(serializedAttempt.includes('correctAnswer'), false);
    assert.equal(serializedAttempt.includes('Secret explanation'), false);

    // Verify endsAt ≈ startedAt + 1800s
    const deltaMs = Date.parse(attempt1.endsAt) - Date.parse(attempt1.startedAt);
    assert.equal(deltaMs, 1800 * 1000);

    // 7. Reload / second start call preserves identical question order, option order, and endsAt
    const reloadRes = await fetch(`${srv.baseUrl}/api/sessions/${attempt1.sessionId}`, {
      headers: { Authorization: `Bearer ${student1Data.token}` },
    });
    assert.equal(reloadRes.status, 200);
    const reloaded = ((await reloadRes.json()) as { item: StudentExamAttemptState }).item;
    assert.equal(reloaded.startedAt, attempt1.startedAt);
    assert.equal(reloaded.endsAt, attempt1.endsAt);
    assert.deepEqual(
      reloaded.questions.map((q) => ({ id: q.id, opts: q.options.map((o) => o.id) })),
      attempt1.questions.map((q) => ({ id: q.id, opts: q.options.map((o) => o.id) }))
    );

    // 8. Another student cannot read, edit, or submit Student 1's session
    const s2Get = await fetch(`${srv.baseUrl}/api/sessions/${attempt1.sessionId}`, {
      headers: { Authorization: `Bearer ${student2Data.token}` },
    });
    assert.equal(s2Get.status, 403);

    const s2Put = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${attempt1.questions[0]!.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student2Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: attempt1.questions[0]!.options[0]!.id }),
      }
    );
    assert.equal(s2Put.status, 403);

    // 9. Versioned autosave + stale version rejection + invalid option rejection
    const qFirst = attempt1.questions[0]!;
    const qSecond = attempt1.questions[1]!;

    const badOptRes = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qFirst.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: 'non-existent-option' }),
      }
    );
    assert.equal(badOptRes.status, 400);

    // Pick the actual correct option from DB for Q1 (+4 marks) and wrong option for Q2 (-1 mark) -> expected 3?
    // Wait: let's pick correct for BOTH (+8 marks >= 4 passingMarks -> 'passed')
    const q1CorrectOpt = (
      await srv.db.get<{ id: string }>(
        `SELECT id FROM question_options WHERE question_id = ? AND is_correct = TRUE`,
        qFirst.id
      )
    )!.id;
    const q2CorrectOpt = (
      await srv.db.get<{ id: string }>(
        `SELECT id FROM question_options WHERE question_id = ? AND is_correct = TRUE`,
        qSecond.id
      )
    )!.id;

    const save1Res = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qFirst.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: qFirst.options[0]!.id, expectedVersion: 0 }),
      }
    );
    assert.equal(save1Res.status, 200);
    assert.equal(((await save1Res.json()) as { item: { version: number } }).item.version, 1);

    // Update Q1 with expectedVersion 1 -> version 2
    const save2Res = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qFirst.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: q1CorrectOpt, expectedVersion: 1 }),
      }
    );
    assert.equal(save2Res.status, 200);
    assert.equal(((await save2Res.json()) as { item: { version: number } }).item.version, 2);

    // Stale version 0 or 1 now rejected with 409
    const staleRes = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qFirst.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: qFirst.options[0]!.id, expectedVersion: 1 }),
      }
    );
    assert.equal(staleRes.status, 409);

    // Answer Q2 correctly
    const saveQ2Res = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qSecond.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: q2CorrectOpt, expectedVersion: 0 }),
      }
    );
    assert.equal(saveQ2Res.status, 200);

    // 10. Submit Exam + Verify Idempotent Double-Submit + Grading + Post-Submit Lock
    const [subRes1, subRes2] = await Promise.all([
      fetch(`${srv.baseUrl}/api/sessions/${attempt1.sessionId}/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${student1Data.token}` },
      }),
      fetch(`${srv.baseUrl}/api/sessions/${attempt1.sessionId}/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${student1Data.token}` },
      }),
    ]);
    assert.equal(subRes1.status, 200);
    assert.equal(subRes2.status, 200);
    const subBody = ((await subRes1.json()) as { item: { status: string; answeredCount: number } }).item;
    assert.equal(subBody.status, 'SUBMITTED');
    assert.equal(subBody.answeredCount, 2);

    // Only 1 exam_results row exists with exact score 8 (passed)
    const results = await srv.db.all<{
      objective_marks: number;
      total_marks: number;
      result_status: string;
    }>(
      `SELECT objective_marks, total_marks, result_status FROM exam_results WHERE session_id = ?`,
      attempt1.sessionId
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.objective_marks, 8);
    assert.equal(results[0]!.total_marks, 8);
    assert.equal(results[0]!.result_status, 'passed');

    // Editing answers after submit returns 409
    const postSubmitEdit = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt1.sessionId}/answers/${qFirst.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student1Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: qFirst.options[0]!.id }),
      }
    );
    assert.equal(postSubmitEdit.status, 409);

    // 11. Deadline Auto-Submission & Late-Answer Rejection (Student 2)
    const checkIn2 = await fetch(`${srv.baseUrl}/api/student/check-in/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student2Data.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId }),
    });
    const qr2 = ((await checkIn2.json()) as { item: { qrToken: string } }).item.qrToken;
    await fetch(`${srv.baseUrl}/api/teacher/qr/authorize`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherData.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: qr2, entryMethod: 'manual', decision: 'authorize' }),
    });
    const start2 = await fetch(`${srv.baseUrl}/api/exams/${examId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${student2Data.token}` },
    });
    const attempt2 = ((await start2.json()) as { item: StudentExamAttemptState }).item;

    // Save wrong option on Q1 (-1 clamped to 0) before expiry
    const q2FirstWrong = (
      await srv.db.get<{ id: string }>(
        `SELECT id FROM question_options WHERE question_id = ? AND is_correct = FALSE LIMIT 1`,
        attempt2.questions[0]!.id
      )
    )!.id;
    await fetch(`${srv.baseUrl}/api/sessions/${attempt2.sessionId}/answers/${attempt2.questions[0]!.id}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${student2Data.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ selectedOptionId: q2FirstWrong, expectedVersion: 0 }),
    });

    // Simulate server deadline expiry by setting ends_at in the past
    await srv.db.run(
      `UPDATE exam_sessions SET ends_at = ? WHERE id = ?`,
      new Date(Date.now() - 10_000).toISOString(),
      attempt2.sessionId
    );

    // Late write is rejected with 409 and triggers AUTO_SUBMITTED
    const lateEdit = await fetch(
      `${srv.baseUrl}/api/sessions/${attempt2.sessionId}/answers/${attempt2.questions[1]!.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${student2Data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: attempt2.questions[1]!.options[0]!.id }),
      }
    );
    assert.equal(lateEdit.status, 409);

    const session2After = (await srv.db.get<{ status: string }>(
      `SELECT status FROM exam_sessions WHERE id = ?`,
      attempt2.sessionId
    ))!;
    assert.equal(session2After.status, 'AUTO_SUBMITTED');

    const result2 = (await srv.db.get<{ objective_marks: number; result_status: string }>(
      `SELECT objective_marks, result_status FROM exam_results WHERE session_id = ?`,
      attempt2.sessionId
    ))!;
    assert.equal(result2.objective_marks, 0);
    assert.equal(result2.result_status, 'failed');

    // Also verify background sweep helper works cleanly when idle
    assert.equal(await sweepExpiredExamSessions(srv.db, srv.wsHub), 0);
  } finally {
    await srv.close();
  }
});
