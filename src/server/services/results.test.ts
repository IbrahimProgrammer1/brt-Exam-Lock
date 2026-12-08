import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type {
  AdminResultsSnapshot,
  DescriptiveGradingQueueSnapshot,
  ExamReleaseResult,
  GradeDescriptiveResponseResult,
  StudentExamAttemptState,
  StudentReleasedResultDetail,
  StudentResultSummaryItem,
} from '../../shared/types.ts';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import { buildCsvDocument, sanitizeCsvCell } from './results.ts';

async function startResultsTestServer() {
  const db = createSqliteDatabase(':memory:');
  const app = createApiApp(db);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    db,
    baseUrl,
    close: async () => {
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

async function textRequest(
  baseUrl: string,
  path: string,
  token: string
): Promise<{ status: number; headers: Headers; text: string }> {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

test('CSV sanitization unit: neutralizes spreadsheet formulas, leading whitespace formulas, and escapes quotes', () => {
  assert.equal(sanitizeCsvCell('=CMD()'), `"'=CMD()"`);
  assert.equal(sanitizeCsvCell('+SUM(A1:A2)'), `"'${'+SUM(A1:A2)'}"`);
  assert.equal(sanitizeCsvCell('-1+1'), `"'-1+1"`);
  assert.equal(sanitizeCsvCell('@SUM(1,1)'), `"'@SUM(1,1)"`);
  assert.equal(sanitizeCsvCell('  =HYPERLINK("x")'), `"'  =HYPERLINK(""x"")"`);
  assert.equal(sanitizeCsvCell('\t=2+2'), `"'\t=2+2"`);
  assert.equal(sanitizeCsvCell('Normal "Quoted" Value'), `"Normal ""Quoted"" Value"`);
  assert.equal(sanitizeCsvCell(null), `""`);

  const doc = buildCsvDocument(['Student', 'Answer'], [['=evil()', 'Safe, value']]);
  assert.ok(doc.includes(`"'=evil()","Safe, value"`));
});

test('Phase 9 integration: descriptive grading queue, score recomputation, release/withhold gating, explanation toggle, scoping & CSV exports', async () => {
  const srv = await startResultsTestServer();
  try {
    // 1. Bootstrap admin + sample teacher & student
    const boot = await jsonRequest<{
      token: string;
    }>(srv.baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      body: {
        fullName: 'Chief Admin',
        email: 'admin@examlock.local',
        password: 'AdminPassword123!',
        createSampleAccounts: true,
        samplePassword: 'UserPassword123!',
      },
    });
    assert.equal(boot.status, 201);
    const adminToken = boot.data.token;

    // 2. Login sample teacher & student + create second student & unassigned teacher
    const teacherLogin = await jsonRequest<{ token: string; user: { teacherId: string } }>(
      srv.baseUrl,
      '/api/auth/login',
      {
        method: 'POST',
        body: { email: 'teacher@examlock.local', password: 'UserPassword123!' },
      }
    );
    const teacherToken = teacherLogin.data.token;
    const assignedTeacherId = teacherLogin.data.user.teacherId;

    const studentLogin = await jsonRequest<{ token: string; user: { studentId: string } }>(
      srv.baseUrl,
      '/api/auth/login',
      {
        method: 'POST',
        body: { email: 'student@examlock.local', password: 'UserPassword123!' },
      }
    );
    const studentToken = studentLogin.data.token;
    const studentId = studentLogin.data.user.studentId;

    const otherStudentRes = await jsonRequest<{ item: { id: string } }>(
      srv.baseUrl,
      '/api/admin/students',
      {
        method: 'POST',
        token: adminToken,
        body: {
          fullName: '=CMD() Student',
          email: 'student2@examlock.local',
          studentNumber: 'STU-202',
          password: 'UserPassword123!',
        },
      }
    );
    assert.equal(otherStudentRes.status, 201);
    const otherStudentLogin = await jsonRequest<{ token: string }>(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'student2@examlock.local', password: 'UserPassword123!' },
    });
    const otherStudentToken = otherStudentLogin.data.token;

    const otherTeacherRes = await jsonRequest<{ item: { id: string } }>(
      srv.baseUrl,
      '/api/admin/teachers',
      {
        method: 'POST',
        token: adminToken,
        body: {
          fullName: 'Unassigned Teacher',
          email: 'teacher2@examlock.local',
          employeeNumber: 'TCH-202',
          password: 'UserPassword123!',
        },
      }
    );
    assert.equal(otherTeacherRes.status, 201);
    const otherTeacherLogin = await jsonRequest<{ token: string }>(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'teacher2@examlock.local', password: 'UserPassword123!' },
    });
    const otherTeacherToken = otherTeacherLogin.data.token;

    // 3. Create Subject, Question Bank, 1 MCQ (5 marks) + 1 short_text (5 marks)
    const subjectRes = await jsonRequest<{ item: { id: string } }>(
      srv.baseUrl,
      '/api/admin/subjects',
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'Operating Systems', code: 'CS301' },
      }
    );
    assert.equal(subjectRes.status, 201);
    const subjectId = subjectRes.data.item.id;

    const bankRes = await jsonRequest<{ item: { id: string } }>(
      srv.baseUrl,
      '/api/admin/question-banks',
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'OS Midterm Bank', subjectId },
      }
    );
    assert.equal(bankRes.status, 201);
    const bankId = bankRes.data.item.id;

    const mcqRes = await jsonRequest<{ item: { id: string; options: Array<{ id: string; isCorrect: boolean }> } }>(
      srv.baseUrl,
      `/api/admin/question-banks/${bankId}/questions`,
      {
        method: 'POST',
        token: adminToken,
        body: {
          questionType: 'mcq_single',
          topic: 'Scheduling',
          prompt: 'Which scheduling algorithm can cause starvation of long processes?',
          difficulty: 'medium',
          marks: 5,
          negativeMarks: 0,
          shuffleOptions: false,
          explanation: 'Shortest Job First continuously prioritizes short bursts, starving long jobs.',
          status: 'published',
          options: [
            { optionText: 'Shortest Job First (SJF)', isCorrect: true },
            { optionText: 'Round Robin', isCorrect: false },
          ],
        },
      }
    );
    assert.equal(mcqRes.status, 201);
    const mcqId = mcqRes.data.item.id;
    const correctOptionId = mcqRes.data.item.options.find((o) => o.isCorrect)!.id;

    const descRes = await jsonRequest<{ item: { id: string } }>(
      srv.baseUrl,
      `/api/admin/question-banks/${bankId}/questions`,
      {
        method: 'POST',
        token: adminToken,
        body: {
          questionType: 'short_text',
          topic: 'Synchronization',
          prompt: 'Explain the purpose of a mutex lock in two sentences.',
          difficulty: 'medium',
          marks: 5,
          negativeMarks: 0,
          shuffleOptions: false,
          explanation: 'A mutex guarantees mutual exclusion so only one thread enters a critical section.',
          status: 'published',
          referenceAnswer: 'A mutex enforces mutual exclusion on a shared critical section.',
          gradingRubric: 'Award 3 marks for mutual exclusion and 2 marks for critical section ownership.',
        },
      }
    );
    assert.equal(descRes.status, 201);
    const descId = descRes.data.item.id;

    // 4. Create active exam (10 total marks, 7 passing marks, showExplanations: false initially)
    const now = Date.now();
    const examRes = await jsonRequest<{ item: { id: string } }>(srv.baseUrl, '/api/admin/exams', {
      method: 'POST',
      token: adminToken,
      body: {
        title: 'OS Midterm Assessment',
        subjectId,
        questionBankId: bankId,
        durationSeconds: 1800,
        availableFrom: new Date(now - 60_000).toISOString(),
        availableUntil: new Date(now + 3_600_000).toISOString(),
        totalMarks: 10,
        passingMarks: 7,
        questionsToSelect: 2,
        randomizeQuestions: false,
        randomizeOptions: false,
        allowPreviousNavigation: true,
        allowManualQrFallback: false,
        showExplanations: false,
      },
    });
    assert.equal(examRes.status, 201);
    const examId = examRes.data.item.id;

    await jsonRequest(srv.baseUrl, `/api/admin/exams/${examId}/assignments`, {
      method: 'PUT',
      token: adminToken,
      body: {
        batchIds: [],
        studentIds: [studentId],
        teachers: [{ teacherId: assignedTeacherId, canSuspend: true, canResume: true }],
      },
    });
    await jsonRequest(srv.baseUrl, `/api/admin/exams/${examId}/status`, {
      method: 'POST',
      token: adminToken,
      body: { status: 'active' },
    });

    // 5. Student QR check-in -> teacher authorizes -> student starts, answers MCQ + descriptive, submits
    const qrRes = await jsonRequest<{ item: { qrToken: string; sessionId: string } }>(
      srv.baseUrl,
      '/api/student/check-in/create',
      { method: 'POST', token: studentToken, body: { examId } }
    );
    assert.equal(qrRes.status, 201);
    const sessionId = qrRes.data.item.sessionId;

    const authRes = await jsonRequest(srv.baseUrl, '/api/teacher/qr/authorize', {
      method: 'POST',
      token: teacherToken,
      body: { token: qrRes.data.item.qrToken },
    });
    assert.equal(authRes.status, 200);

    const startRes = await jsonRequest<{ item: StudentExamAttemptState }>(
      srv.baseUrl,
      `/api/exams/${examId}/start`,
      { method: 'POST', token: studentToken }
    );
    assert.equal(startRes.status, 200);

    await jsonRequest(srv.baseUrl, `/api/sessions/${sessionId}/answers/${mcqId}`, {
      method: 'PUT',
      token: studentToken,
      body: { selectedOptionId: correctOptionId },
    });
    await jsonRequest(srv.baseUrl, `/api/sessions/${sessionId}/answers/${descId}`, {
      method: 'PUT',
      token: studentToken,
      body: {
        textAnswer: '=SUM(1,1) Mutual exclusion ensures single-thread critical section entry.',
      },
    });

    // Record one incident so incidents CSV has data too (blur is penalty-only, it
    // does not terminate the attempt the way PAGE_HIDDEN / FULLSCREEN_EXIT do).
    await jsonRequest(srv.baseUrl, `/api/sessions/${sessionId}/incidents`, {
      method: 'POST',
      token: studentToken,
      body: { eventType: 'WINDOW_BLUR', metadata: { trigger: 'window_blur' } },
    });

    const submitRes = await jsonRequest<{ item: { status: string; answeredCount: number } }>(
      srv.baseUrl,
      `/api/sessions/${sessionId}/submit`,
      { method: 'POST', token: studentToken }
    );
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.item.status, 'SUBMITTED');
    assert.equal(submitRes.data.item.answeredCount, 2);

    const adminBeforeGrading = await jsonRequest<{ item: AdminResultsSnapshot }>(
      srv.baseUrl,
      `/api/admin/results?examId=${examId}`,
      { token: adminToken }
    );
    assert.equal(adminBeforeGrading.status, 200);
    assert.equal(adminBeforeGrading.data.item.items[0].resultStatus, 'pending_review');
    assert.equal(adminBeforeGrading.data.item.items[0].objectiveMarks, 5);

    // 6. Before release: student cannot see marks or detail breakdown
    const studentListBefore = await jsonRequest<{ items: StudentResultSummaryItem[] }>(
      srv.baseUrl,
      '/api/student/results',
      { token: studentToken }
    );
    assert.equal(studentListBefore.status, 200);
    assert.equal(studentListBefore.data.items.length, 1);
    assert.equal(studentListBefore.data.items[0].resultsReleased, false);
    assert.equal(studentListBefore.data.items[0].totalMarks, null);
    assert.equal(studentListBefore.data.items[0].objectiveMarks, null);
    assert.equal(studentListBefore.data.items[0].resultStatus, 'unreleased');

    const studentDetailBefore = await jsonRequest<{ error: string }>(
      srv.baseUrl,
      `/api/student/results/${sessionId}`,
      { token: studentToken }
    );
    assert.equal(studentDetailBefore.status, 403);

    // 7. Unassigned teacher blocked from grading queue for this exam & grading mutation
    const unassignedQueue = await jsonRequest<{ item: DescriptiveGradingQueueSnapshot }>(
      srv.baseUrl,
      '/api/teacher/grading-queue',
      { token: otherTeacherToken }
    );
    assert.equal(unassignedQueue.status, 200);
    assert.equal(unassignedQueue.data.item.items.length, 0);

    const unassignedGradeAttempt = await jsonRequest<{ error: string }>(
      srv.baseUrl,
      `/api/teacher/grading/${sessionId}/questions/${descId}`,
      {
        method: 'POST',
        token: otherTeacherToken,
        body: { awardedMarks: 4, feedback: 'Should fail' },
      }
    );
    assert.equal(unassignedGradeAttempt.status, 403);

    // 8. Assigned teacher loads queue, tries out-of-range marks (400), then grades cleanly
    const teacherQueue = await jsonRequest<{ item: DescriptiveGradingQueueSnapshot }>(
      srv.baseUrl,
      `/api/teacher/grading-queue?examId=${examId}&status=pending`,
      { token: teacherToken }
    );
    assert.equal(teacherQueue.status, 200);
    assert.equal(teacherQueue.data.item.pendingCount, 1);
    assert.equal(teacherQueue.data.item.items[0].questionId, descId);
    assert.equal(
      teacherQueue.data.item.items[0].referenceAnswer,
      'A mutex enforces mutual exclusion on a shared critical section.'
    );

    const badGrade = await jsonRequest<{ error: string }>(
      srv.baseUrl,
      `/api/teacher/grading/${sessionId}/questions/${descId}`,
      {
        method: 'POST',
        token: teacherToken,
        body: { awardedMarks: 8, feedback: 'Exceeds max' },
      }
    );
    assert.equal(badGrade.status, 400);

    // First grade with 1 mark -> total 6 < 7 passingMarks -> failed
    const failGrade = await jsonRequest<{ item: GradeDescriptiveResponseResult }>(
      srv.baseUrl,
      `/api/teacher/grading/${sessionId}/questions/${descId}`,
      {
        method: 'POST',
        token: teacherToken,
        body: { awardedMarks: 1, feedback: 'Missing critical section details.' },
      }
    );
    assert.equal(failGrade.status, 200);
    assert.equal(failGrade.data.item.totalMarks, 6);
    assert.equal(failGrade.data.item.resultStatus, 'failed');

    // Update grade to 4 marks -> total 9 >= 7 passingMarks -> passed
    const passGrade = await jsonRequest<{ item: GradeDescriptiveResponseResult }>(
      srv.baseUrl,
      `/api/teacher/grading/${sessionId}/questions/${descId}`,
      {
        method: 'POST',
        token: teacherToken,
        body: { awardedMarks: 4, feedback: 'Clear explanation of mutual exclusion.' },
      }
    );
    assert.equal(passGrade.status, 200);
    assert.equal(passGrade.data.item.objectiveMarks, 5);
    assert.equal(passGrade.data.item.descriptiveMarks, 4);
    assert.equal(passGrade.data.item.totalMarks, 9);
    assert.equal(passGrade.data.item.resultStatus, 'passed');

    // 9. Admin inspects results snapshot & releases results (showExplanations: false first)
    const adminResults = await jsonRequest<{ item: AdminResultsSnapshot }>(
      srv.baseUrl,
      `/api/admin/results?examId=${examId}`,
      { token: adminToken }
    );
    assert.equal(adminResults.status, 200);
    assert.equal(adminResults.data.item.summary.passedCount, 1);
    assert.equal(adminResults.data.item.items[0].totalMarks, 9);
    assert.equal(adminResults.data.item.items[0].incidentCount, 1);

    const releaseHidden = await jsonRequest<{ item: ExamReleaseResult }>(
      srv.baseUrl,
      `/api/admin/exams/${examId}/results-release`,
      {
        method: 'POST',
        token: adminToken,
        body: { released: true, showExplanations: false },
      }
    );
    assert.equal(releaseHidden.status, 200);
    assert.equal(releaseHidden.data.item.resultsReleased, true);
    assert.equal(releaseHidden.data.item.showExplanations, false);

    // Student sees scores & grader feedback, but explanations remain hidden
    const studentDetailHidden = await jsonRequest<{ item: StudentReleasedResultDetail }>(
      srv.baseUrl,
      `/api/student/results/${sessionId}`,
      { token: studentToken }
    );
    assert.equal(studentDetailHidden.status, 200);
    assert.equal(studentDetailHidden.data.item.totalMarks, 9);
    assert.equal(studentDetailHidden.data.item.resultStatus, 'passed');
    assert.equal(studentDetailHidden.data.item.showExplanations, false);
    const descItemHidden = studentDetailHidden.data.item.questions.find((q) => q.questionId === descId)!;
    assert.equal(descItemHidden.awardedMarks, 4);
    assert.equal(descItemHidden.graderFeedback, 'Clear explanation of mutual exclusion.');
    assert.equal(descItemHidden.explanation, null);
    assert.equal(descItemHidden.correctAnswerSummary, null);

    // Cross-student access is strictly blocked
    const crossStudent = await jsonRequest<{ error: string }>(
      srv.baseUrl,
      `/api/student/results/${sessionId}`,
      { token: otherStudentToken }
    );
    assert.equal(crossStudent.status, 403);

    // 10. Enable explanations -> student now sees explanations & model answers
    await jsonRequest(srv.baseUrl, `/api/admin/exams/${examId}/results-release`, {
      method: 'POST',
      token: adminToken,
      body: { released: true, showExplanations: true },
    });
    const studentDetailShown = await jsonRequest<{ item: StudentReleasedResultDetail }>(
      srv.baseUrl,
      `/api/student/results/${sessionId}`,
      { token: studentToken }
    );
    assert.equal(studentDetailShown.status, 200);
    assert.equal(studentDetailShown.data.item.showExplanations, true);
    const mcqItemShown = studentDetailShown.data.item.questions.find((q) => q.questionId === mcqId)!;
    assert.ok(mcqItemShown.explanation?.includes('Shortest Job First'));
    assert.equal(mcqItemShown.correctAnswerSummary, 'Shortest Job First (SJF)');
    const descItemShown = studentDetailShown.data.item.questions.find((q) => q.questionId === descId)!;
    assert.equal(
      descItemShown.correctAnswerSummary,
      'A mutex enforces mutual exclusion on a shared critical section.'
    );

    // Manual withhold hides results again cleanly
    await jsonRequest(srv.baseUrl, `/api/admin/exams/${examId}/results-release`, {
      method: 'POST',
      token: adminToken,
      body: { released: false },
    });
    const studentAfterWithhold = await jsonRequest<{ error: string }>(
      srv.baseUrl,
      `/api/student/results/${sessionId}`,
      { token: studentToken }
    );
    assert.equal(studentAfterWithhold.status, 403);

    // 11. CSV exports verify content headers, exact scores, and audit log generation
    const resultsCsv = await textRequest(
      srv.baseUrl,
      `/api/admin/reports/results.csv?examId=${examId}`,
      adminToken
    );
    assert.equal(resultsCsv.status, 200);
    assert.ok(resultsCsv.headers.get('content-type')?.includes('text/csv'));
    assert.ok(resultsCsv.text.includes('"OS Midterm Assessment"'));
    assert.ok(resultsCsv.text.includes('"5","4","9","10","7","passed"'));

    const incidentsCsv = await textRequest(
      srv.baseUrl,
      `/api/admin/reports/incidents.csv?examId=${examId}`,
      adminToken
    );
    assert.equal(incidentsCsv.status, 200);
    assert.ok(incidentsCsv.text.includes('"WINDOW_BLUR"'));

    const auditCsv = await textRequest(
      srv.baseUrl,
      '/api/admin/reports/audit-logs.csv?action=TEACHER_GRADE_DESCRIPTIVE',
      adminToken
    );
    assert.equal(auditCsv.status, 200);
    assert.ok(auditCsv.text.includes('"TEACHER_GRADE_DESCRIPTIVE"'));
  } finally {
    await srv.close();
  }
});
