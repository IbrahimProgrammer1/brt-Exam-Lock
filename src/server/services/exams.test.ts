import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';

async function startTestServer() {
  const db = createSqliteDatabase(':memory:');
  const app = createApiApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }
  return {
    db,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Phase 4 API integration: exam CRUD validation, status transitions, batch/student/teacher assignments, student isolation, and RBAC', async () => {
  const srv = await startTestServer();
  try {
    // 1. Bootstrap admin + sample teacher & student
    const bootRes = await fetch(`${srv.baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Admin One',
        email: 'admin@inst.edu',
        password: 'AdminPassword123!',
        createSampleAccounts: true,
        samplePassword: 'PilotPassword123!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const adminToken = ((await bootRes.json()) as { token: string }).token;

    const teacherLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@examlock.local', password: 'PilotPassword123!' }),
    });
    assert.equal(teacherLogin.status, 200);
    const teacherData = (await teacherLogin.json()) as { token: string; user: { teacherId: string } };
    const teacherToken = teacherData.token;
    const sampleTeacherId = teacherData.user.teacherId;

    const studentLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotPassword123!' }),
    });
    assert.equal(studentLogin.status, 200);
    const studentData = (await studentLogin.json()) as { token: string; user: { studentId: string; batchId: string } };
    const student1Token = studentData.token;
    const student1Id = studentData.user.studentId;
    const batch1Id = studentData.user.batchId;

    // Create a second batch, second student (unassigned), and third student (direct assigned)
    const batch2Res = await fetch(`${srv.baseUrl}/api/admin/batches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Cohort B', description: 'Unassigned batch' }),
    });
    assert.equal(batch2Res.status, 201);
    const batch2Id = ((await batch2Res.json()) as { item: { id: string } }).item.id;

    const s2Res = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Unassigned Student',
        email: 'unassigned@inst.edu',
        studentNumber: 'STU-9002',
        batchId: batch2Id,
        password: 'StudentPassword123!',
      }),
    });
    assert.equal(s2Res.status, 201);

    const s2Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unassigned@inst.edu', password: 'StudentPassword123!' }),
    });
    const student2Token = ((await s2Login.json()) as { token: string }).token;

    const s3Res = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Direct Assigned Student',
        email: 'direct@inst.edu',
        studentNumber: 'STU-9003',
        batchId: batch2Id,
        password: 'StudentPassword123!',
      }),
    });
    assert.equal(s3Res.status, 201);
    const student3Id = ((await s3Res.json()) as { item: { id: string } }).item.id;

    const s3Login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'direct@inst.edu', password: 'StudentPassword123!' }),
    });
    const student3Token = ((await s3Login.json()) as { token: string }).token;

    // Create 2 subjects + banks
    const sub1Res = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Operating Systems', code: 'CS302' }),
    });
    const subject1Id = ((await sub1Res.json()) as { item: { id: string } }).item.id;

    const sub2Res = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Databases', code: 'CS305' }),
    });
    const subject2Id = ((await sub2Res.json()) as { item: { id: string } }).item.id;

    const bank1Res = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'OS Bank', subjectId: subject1Id }),
    });
    const bank1Id = ((await bank1Res.json()) as { item: { id: string } }).item.id;

    const bank2Res = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'DB Bank', subjectId: subject2Id }),
    });
    const bank2Id = ((await bank2Res.json()) as { item: { id: string } }).item.id;

    // Seed 2 published questions and 1 draft question into bank1
    for (const i of [1, 2]) {
      const qRes = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bank1Id}/questions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionType: 'mcq_single',
          prompt: `OS Question ${i}`,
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
    const fromIso = new Date(nowMs - 10 * 60 * 1000).toISOString();
    const untilIso = new Date(nowMs + 2 * 60 * 60 * 1000).toISOString();

    // 2. RBAC checks on Admin, Teacher, and Student exam routes
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/admin/exams`, {
          headers: { Authorization: `Bearer ${student1Token}` },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/admin/exams`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/teacher/exams`, {
          headers: { Authorization: `Bearer ${student1Token}` },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/student/exams`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).status,
      403
    );

    // 3. Validation checks on exam creation
    // Mismatched subject and bank
    const mismatchRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad Bank Exam',
        subjectId: subject1Id,
        questionBankId: bank2Id,
        durationSeconds: 1800,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 2,
      }),
    });
    assert.equal(mismatchRes.status, 400);

    // Closing time before start time
    const badWindowRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad Window Exam',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 1800,
        availableFrom: untilIso,
        availableUntil: fromIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 2,
      }),
    });
    assert.equal(badWindowRes.status, 400);

    // Passing marks > total marks
    const badMarksRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad Marks Exam',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 1800,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 12,
        questionsToSelect: 2,
      }),
    });
    assert.equal(badMarksRes.status, 400);

    // Suspend threshold < warning threshold
    const badPolicyRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad Policy Exam',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 1800,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 2,
        violationPolicy: { warningThreshold: 3, suspendThreshold: 2, requireFullscreen: true },
      }),
    });
    assert.equal(badPolicyRes.status, 400);

    // 4. Create valid draft exam requiring 3 questions (bank only has 2 published right now)
    const createRes = await fetch(`${srv.baseUrl}/api/admin/exams`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'CS302 Midterm Examination',
        description: 'Processes, threads, and scheduling',
        instructions: 'Read every prompt carefully.',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 2700,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 3,
        randomizeQuestions: true,
        randomizeOptions: false,
        allowPreviousNavigation: false,
        allowManualQrFallback: true,
        violationPolicy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
      }),
    });
    assert.equal(createRes.status, 201);
    const createdExam = ((await createRes.json()) as { item: { id: string; status: string } }).item;
    assert.equal(createdExam.status, 'draft');
    const examId = createdExam.id;

    // Cannot schedule/activate when publishedQuestionsInBank (2) < questionsToSelect (3)
    const schedBlockedRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'scheduled' }),
    });
    assert.equal(schedBlockedRes.status, 400);

    // Update questionsToSelect down to 2
    const patchRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'CS302 Midterm Examination',
        description: 'Processes, threads, and scheduling',
        instructions: 'Read every prompt carefully.',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 2700,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 2,
        randomizeQuestions: true,
        randomizeOptions: false,
        allowPreviousNavigation: false,
        allowManualQrFallback: true,
        violationPolicy: { warningThreshold: 1, suspendThreshold: 2, requireFullscreen: true },
      }),
    });
    assert.equal(patchRes.status, 200);

    // Cannot activate with zero assigned batches/students
    const actBlockedRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(actBlockedRes.status, 400);

    // 5. Assign batch1, student3 directly, and sampleTeacherId (canSuspend=true, canResume=false)
    const assignRes = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/assignments`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batchIds: [batch1Id],
        studentIds: [student3Id],
        teachers: [{ teacherId: sampleTeacherId, canSuspend: true, canResume: false }],
      }),
    });
    assert.equal(assignRes.status, 200);
    const assignJson = (await assignRes.json()) as {
      item: {
        assignedBatchCount: number;
        assignedStudentCount: number;
        assignedTeacherCount: number;
        assignedTeachers: Array<{ teacherId: string; canSuspend: boolean; canResume: boolean }>;
      };
    };
    assert.equal(assignJson.item.assignedBatchCount, 1);
    assert.equal(assignJson.item.assignedStudentCount, 1);
    assert.equal(assignJson.item.assignedTeacherCount, 1);
    assert.equal(assignJson.item.assignedTeachers[0]?.canResume, false);

    // While still draft: students and teacher MUST NOT see draft exam
    const studentDraftList = (await (
      await fetch(`${srv.baseUrl}/api/student/exams`, {
        headers: { Authorization: `Bearer ${student1Token}` },
      })
    ).json()) as { items: Array<{ id: string }> };
    assert.equal(studentDraftList.items.length, 0);

    const studentDraftDetail = await fetch(`${srv.baseUrl}/api/student/exams/${examId}`, {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(studentDraftDetail.status, 404);

    const teacherDraftList = (await (
      await fetch(`${srv.baseUrl}/api/teacher/exams`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      })
    ).json()) as { items: Array<{ id: string }> };
    assert.equal(teacherDraftList.items.length, 0);

    // 6. Schedule and then Activate exam
    const schedOk = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'scheduled' }),
    });
    assert.equal(schedOk.status, 200);

    const actOk = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(actOk.status, 200);

    // Cannot delete active exam
    const delActive = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delActive.status, 409);

    // 7. Teacher sees assigned active exam with accurate eligible student count (student1 in batch1 + direct student3 = 2)
    const teacherActiveList = (await (
      await fetch(`${srv.baseUrl}/api/teacher/exams`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      })
    ).json()) as {
      items: Array<{
        id: string;
        assignedStudentsCount: number;
        canSuspend: boolean;
        canResume: boolean;
      }>;
    };
    assert.equal(teacherActiveList.items.length, 1);
    assert.equal(teacherActiveList.items[0]?.id, examId);
    assert.equal(teacherActiveList.items[0]?.assignedStudentsCount, 2);
    assert.equal(teacherActiveList.items[0]?.canSuspend, true);
    assert.equal(teacherActiveList.items[0]?.canResume, false);

    // 8. Student1 (via batch) and Student3 (direct) see the active exam; Student2 (unassigned) is strictly blocked
    for (const tok of [student1Token, student3Token]) {
      const listJson = (await (
        await fetch(`${srv.baseUrl}/api/student/exams`, {
          headers: { Authorization: `Bearer ${tok}` },
        })
      ).json()) as {
        items: Array<{ id: string; availabilityWindow: string; allowPreviousNavigation: boolean }>;
      };
      assert.equal(listJson.items.length, 1);
      assert.equal(listJson.items[0]?.id, examId);
      assert.equal(listJson.items[0]?.availabilityWindow, 'open');
      assert.equal(listJson.items[0]?.allowPreviousNavigation, false);

      const detRes = await fetch(`${srv.baseUrl}/api/student/exams/${examId}`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      assert.equal(detRes.status, 200);
    }

    const unassList = (await (
      await fetch(`${srv.baseUrl}/api/student/exams`, {
        headers: { Authorization: `Bearer ${student2Token}` },
      })
    ).json()) as { items: Array<{ id: string }> };
    assert.equal(unassList.items.length, 0);

    const unassDetail = await fetch(`${srv.baseUrl}/api/student/exams/${examId}`, {
      headers: { Authorization: `Bearer ${student2Token}` },
    });
    assert.equal(unassDetail.status, 403);

    // 9. Session-existence structural mutation guard
    const nowIso = new Date().toISOString();
    await srv.db.run(
      `INSERT INTO exam_sessions (id, exam_id, student_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'IN_PROGRESS', ?, ?)`,
      crypto.randomUUID(),
      examId,
      student1Id,
      nowIso,
      nowIso
    );

    const mutBlocked = await fetch(`${srv.baseUrl}/api/admin/exams/${examId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'CS302 Midterm Examination',
        subjectId: subject1Id,
        questionBankId: bank1Id,
        durationSeconds: 2700,
        availableFrom: fromIso,
        availableUntil: untilIso,
        totalMarks: 10,
        passingMarks: 4,
        questionsToSelect: 1,
      }),
    });
    assert.equal(mutBlocked.status, 409);

    // Audit trail verification
    const auditRes = await fetch(`${srv.baseUrl}/api/admin/audit-logs?limit=30`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const actions = ((await auditRes.json()) as { items: Array<{ action: string }> }).items.map(
      (i) => i.action
    );
    assert.ok(actions.includes('ADMIN_EXAM_CREATE'));
    assert.ok(actions.includes('ADMIN_EXAM_UPDATE'));
    assert.ok(actions.includes('ADMIN_EXAM_ASSIGNMENTS_UPDATED'));
    assert.ok(actions.includes('ADMIN_EXAM_STATUS_CHANGE'));
  } finally {
    await srv.close();
  }
});
