import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import {
  DomainError,
} from './institution.ts';
import {
  parseQuestionsCsvText,
  parseQuestionsJsonText,
  toStudentQuestionProjection,
  validateSafeMediaUrl,
} from './questionBank.ts';

test('validateSafeMediaUrl allows safe paths/URLs and blocks XSS/protocol-relative URLs', () => {
  assert.equal(validateSafeMediaUrl(null), null);
  assert.equal(validateSafeMediaUrl('   '), null);
  assert.equal(validateSafeMediaUrl('/assets/diagram.png'), '/assets/diagram.png');
  assert.equal(validateSafeMediaUrl('https://cdn.example.edu/q1.png'), 'https://cdn.example.edu/q1.png');
  assert.equal(validateSafeMediaUrl('http://localhost:3000/img.png'), 'http://localhost:3000/img.png');

  assert.throws(() => validateSafeMediaUrl('javascript:alert(1)'), DomainError);
  assert.throws(() => validateSafeMediaUrl('data:text/html,<script>alert(1)</script>'), DomainError);
  assert.throws(() => validateSafeMediaUrl('//evil.example.com/x.png'), DomainError);
});

test('toStudentQuestionProjection strips all answer keys, rubrics, and explanations', () => {
  const projected = toStudentQuestionProjection(
    {
      id: 'q-1',
      questionBankId: 'bank-1',
      questionType: 'mcq_multi',
      topic: 'Graphs',
      prompt: 'Select all spanning tree properties.',
      codeBlock: 'graph.edges()',
      mediaUrl: '/diagram.png',
      difficulty: 'medium',
      marks: 4,
      negativeMarks: 1,
      shuffleOptions: true,
      content: { multiSelectScoring: 'partial_credit' },
      correctAnswer: {
        optionIds: ['opt-1', 'opt-3'],
        referenceAnswer: 'secret-ref',
        gradingRubric: 'secret-rubric',
      },
      explanation: 'A spanning tree is connected and acyclic.',
      status: 'published',
      options: [
        { id: 'opt-1', optionText: 'Connected', optionOrder: 1, isCorrect: true },
        { id: 'opt-2', optionText: 'Contains cycles', optionOrder: 2, isCorrect: false },
        { id: 'opt-3', optionText: 'V - 1 edges', optionOrder: 3, isCorrect: true },
      ],
      createdBy: 'admin-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    ['opt-3', 'opt-1', 'opt-2']
  );

  assert.equal(projected.options[0]?.id, 'opt-3');
  assert.equal(projected.options[0]?.displayOrder, 1);
  assert.equal(projected.options[1]?.id, 'opt-1');
  assert.equal(projected.multiSelectScoring, 'partial_credit');

  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes('isCorrect'), false);
  assert.equal(serialized.includes('correctAnswer'), false);
  assert.equal(serialized.includes('explanation'), false);
  assert.equal(serialized.includes('secret-ref'), false);
  assert.equal(serialized.includes('secret-rubric'), false);
  assert.equal(serialized.includes('acyclic'), false);
});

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

test('Phase 3 API integration: question bank CRUD, 4 question types, lifecycle, student preview isolation, delete guard, RBAC', async () => {
  const srv = await startTestServer();
  try {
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

    const studentLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotPassword123!' }),
    });
    const studentToken = ((await studentLogin.json()) as { token: string }).token;

    const teacherLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@examlock.local', password: 'PilotPassword123!' }),
    });
    const teacherToken = ((await teacherLogin.json()) as { token: string }).token;

    // RBAC check
    for (const badToken of [studentToken, teacherToken]) {
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
            headers: { Authorization: `Bearer ${badToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${badToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Hack', subjectId: 'sub-1' }),
          })
        ).status,
        403
      );
    }

    // Create subject
    const subRes = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Algorithms & Data Structures', code: 'CS301' }),
    });
    assert.equal(subRes.status, 201);
    const subjectId = ((await subRes.json()) as { item: { id: string } }).item.id;

    // Create question bank
    const bankRes = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'CS301 Midterm Bank',
        subjectId,
        description: 'Core trees and sorting questions',
      }),
    });
    assert.equal(bankRes.status, 201);
    const bankId = ((await bankRes.json()) as { item: { id: string } }).item.id;

    // Duplicate bank in same subject rejected
    const dupBankRes = await fetch(`${srv.baseUrl}/api/admin/question-banks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'cs301 midterm bank', subjectId }),
    });
    assert.equal(dupBankRes.status, 409);

    // Invalid mcq_single (2 correct options) rejected
    const badMcqRes = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionType: 'mcq_single',
        prompt: 'Bad single MCQ',
        marks: 2,
        options: [
          { optionText: 'A', isCorrect: true },
          { optionText: 'B', isCorrect: true },
        ],
      }),
    });
    assert.equal(badMcqRes.status, 400);

    // Valid mcq_single
    const q1Res = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionType: 'mcq_single',
        topic: 'Sorting',
        prompt: 'What is the worst-case time complexity of Merge Sort?',
        difficulty: 'easy',
        marks: 2,
        negativeMarks: 0.5,
        shuffleOptions: true,
        explanation: 'Merge sort always splits evenly in O(n log n).',
        status: 'published',
        options: [
          { optionText: 'O(n log n)', isCorrect: true },
          { optionText: 'O(n^2)', isCorrect: false },
          { optionText: 'O(n)', isCorrect: false },
        ],
      }),
    });
    assert.equal(q1Res.status, 201);
    const q1Id = ((await q1Res.json()) as { item: { id: string } }).item.id;

    // Valid mcq_multi
    const q2Res = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionType: 'mcq_multi',
        topic: 'Trees',
        prompt: 'Which traversals visit the root before the right subtree?',
        difficulty: 'medium',
        marks: 3,
        multiSelectScoring: 'partial_credit',
        status: 'draft',
        options: [
          { optionText: 'Pre-order', isCorrect: true },
          { optionText: 'In-order', isCorrect: true },
          { optionText: 'Post-order', isCorrect: false },
        ],
      }),
    });
    assert.equal(q2Res.status, 201);
    const q2Id = ((await q2Res.json()) as { item: { id: string } }).item.id;

    // Short text & Long descriptive
    const q3Res = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionType: 'short_text',
        topic: 'Asymptotics',
        prompt: 'State the tight bound for binary search.',
        marks: 2,
        referenceAnswer: 'Theta(log n)',
        caseSensitive: false,
        maxLength: 100,
        status: 'published',
      }),
    });
    assert.equal(q3Res.status, 201);

    const q4Res = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}/questions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionType: 'long_text',
        topic: 'Dynamic Programming',
        prompt: 'Explain memoization vs tabulation.',
        codeBlock: 'function fib(n) { /* ... */ }',
        marks: 5,
        gradingRubric: '2 marks top-down, 2 marks bottom-up, 1 mark space tradeoff',
        status: 'published',
      }),
    });
    assert.equal(q4Res.status, 201);
    const q4Id = ((await q4Res.json()) as { item: { id: string } }).item.id;

    // Student preview endpoint strips keys
    const previewRes = await fetch(`${srv.baseUrl}/api/admin/questions/${q1Id}/student-preview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(previewRes.status, 200);
    const previewText = await previewRes.text();
    assert.equal(previewText.includes('isCorrect'), false);
    assert.equal(previewText.includes('correctAnswer'), false);
    assert.equal(previewText.includes('Merge sort always splits'), false);

    // Status transition draft -> published
    const pubRes = await fetch(`${srv.baseUrl}/api/admin/questions/${q2Id}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'published' }),
    });
    assert.equal(pubRes.status, 200);
    assert.equal(((await pubRes.json()) as { item: { status: string } }).item.status, 'published');

    // Delete unused question succeeds
    const delUnused = await fetch(`${srv.baseUrl}/api/admin/questions/${q4Id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delUnused.status, 200);

    // Simulate attempt_questions reference on q1 -> delete blocked (409), archive allowed (200)
    const now = new Date().toISOString();
    const examId = crypto.randomUUID();
    const sessId = crypto.randomUUID();
    const stuRow = (await srv.db.get<{ id: string }>(`SELECT id FROM students LIMIT 1`))!;
    await srv.db.run(
      `INSERT INTO exams (id, title, subject_id, question_bank_id, duration_seconds, available_from, available_until, total_marks, passing_marks, questions_to_select, created_at, updated_at)
       VALUES (?, 'Exam 1', ?, ?, 1800, ?, ?, 10, 5, 1, ?, ?)`,
      examId,
      subjectId,
      bankId,
      now,
      now,
      now,
      now
    );
    await srv.db.run(
      `INSERT INTO exam_sessions (id, exam_id, student_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'IN_PROGRESS', ?, ?)`,
      sessId,
      examId,
      stuRow.id,
      now,
      now
    );
    await srv.db.run(
      `INSERT INTO attempt_questions (id, session_id, question_id, display_order, option_order_json, marks)
       VALUES (?, ?, ?, 1, '[]', 2)`,
      crypto.randomUUID(),
      sessId,
      q1Id
    );

    const delBlocked = await fetch(`${srv.baseUrl}/api/admin/questions/${q1Id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delBlocked.status, 409);

    const delBankBlocked = await fetch(`${srv.baseUrl}/api/admin/question-banks/${bankId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delBankBlocked.status, 409);

    const archiveRes = await fetch(`${srv.baseUrl}/api/admin/questions/${q1Id}/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'archived' }),
    });
    assert.equal(archiveRes.status, 200);

    // Audit trail verification
    const auditRes = await fetch(`${srv.baseUrl}/api/admin/audit-logs?limit=30`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(auditRes.status, 200);
    const actions = ((await auditRes.json()) as { items: Array<{ action: string }> }).items.map(
      (i) => i.action
    );
    assert.ok(actions.includes('ADMIN_QUESTION_BANK_CREATE'));
    assert.ok(actions.includes('ADMIN_QUESTION_CREATE'));
    assert.ok(actions.includes('ADMIN_QUESTION_STATUS_CHANGE'));
    assert.ok(actions.includes('ADMIN_QUESTION_DELETE'));

    // Bulk import CSV (valid rows + 1 invalid row skipped with clear error)
    const csvPayload = [
      'question_type,prompt,marks,difficulty,topic,status,option_1,option_2,option_3,option_4,correct_options,explanation',
      'mcq_single,"What is the default HTTPS port?",2,easy,Networking,published,80,443,22,8080,2,"HTTPS runs on port 443."',
      'mcq_multi,"Select all valid HTTP methods.",3,medium,Web,published,GET,PUSH,POST,DELETE,"A,C,D","GET, POST, and DELETE are standard HTTP methods."',
      'mcq_single,"Broken question missing correct key",1,easy,Test,published,Opt1,Opt2,,,',
      'short_text,"Name the primary key constraint acronym.",1,easy,SQL,published,,,,,,PK',
    ].join('\n');

    const bulkCsvRes = await fetch(
      `${srv.baseUrl}/api/admin/question-banks/${bankId}/questions/bulk-import`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'csv', content: csvPayload }),
      }
    );
    assert.equal(bulkCsvRes.status, 200);
    const bulkCsvResult = (
      (await bulkCsvRes.json()) as {
        result: { totalRows: number; importedCount: number; skippedCount: number; errors: Array<{ row: number }> };
      }
    ).result;
    assert.equal(bulkCsvResult.totalRows, 4);
    assert.equal(bulkCsvResult.importedCount, 3);
    assert.equal(bulkCsvResult.skippedCount, 1);
    assert.equal(bulkCsvResult.errors[0]?.row, 4);

    // Bulk import JSON
    const jsonPayload = JSON.stringify([
      {
        questionType: 'long_text',
        prompt: 'Explain two-phase commit.',
        marks: 10,
        difficulty: 'hard',
        topic: 'Distributed Systems',
        gradingRubric: 'Prepare phase (5), Commit phase (5).',
      },
    ]);
    const bulkJsonRes = await fetch(
      `${srv.baseUrl}/api/admin/question-banks/${bankId}/questions/bulk-import`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'json', content: jsonPayload, defaultStatus: 'published' }),
      }
    );
    assert.equal(bulkJsonRes.status, 200);
    const bulkJsonResult = ((await bulkJsonRes.json()) as { result: { importedCount: number } }).result;
    assert.equal(bulkJsonResult.importedCount, 1);

    // Verify RBAC blocks student from bulk import
    const badBulkRes = await fetch(
      `${srv.baseUrl}/api/admin/question-banks/${bankId}/questions/bulk-import`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'csv', content: csvPayload }),
      }
    );
    assert.equal(badBulkRes.status, 403);
  } finally {
    await srv.close();
  }
});

test('parseQuestionsCsvText and parseQuestionsJsonText handle multiline quotes, letter keys, and error rows', () => {
  const csv = `question_type,prompt,marks,option_1,option_2,option_3,correct_options
mcq_single,"Line 1
Line 2",2,Alpha,Beta,Gamma,B
mcq_multi,"Pick two",4,One,Two,Three,"1;3"
mcq_single,"Bad option index",1,Yes,No,,9`;

  const parsedCsv = parseQuestionsCsvText(csv, 'draft');
  assert.equal(parsedCsv.items.length, 2);
  assert.equal(parsedCsv.parseErrors.length, 1);
  assert.equal(parsedCsv.items[0]?.input.prompt, 'Line 1\nLine 2');
  assert.equal(parsedCsv.items[0]?.input.options?.[1]?.isCorrect, true);
  assert.equal(parsedCsv.items[1]?.input.options?.[0]?.isCorrect, true);
  assert.equal(parsedCsv.items[1]?.input.options?.[2]?.isCorrect, true);

  const parsedJson = parseQuestionsJsonText(
    JSON.stringify({
      questions: [
        {
          questionType: 'mcq_single',
          prompt: 'JSON MCQ',
          marks: 2,
          options: [
            { optionText: 'X', isCorrect: true },
            { optionText: 'Y', isCorrect: false },
          ],
        },
      ],
    })
  );
  assert.equal(parsedJson.items.length, 1);
  assert.equal(parsedJson.parseErrors.length, 0);
});
