import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import { parseStudentCsvText } from './institution.ts';

test('parseStudentCsvText validates headers, quotes, and in-file duplicates', () => {
  const csv = [
    'full_name,email,student_number,batch,class',
    '"Khan, Bilal",bilal@inst.edu,STU-101,Batch 2026-A,CS-101',
    'Duplicate Email,bilal@inst.edu,STU-102,Batch 2026-A,CS-101',
    'Duplicate ID,other@inst.edu,STU-101,Batch 2026-A,CS-101',
    'Bad Email,not-an-email,STU-103,,',
  ].join('\n');

  const parsed = parseStudentCsvText(csv);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0]?.fullName, 'Khan, Bilal');
  assert.equal(parsed.parseErrors.length, 3);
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

test('Phase 2 API integration: institution CRUD, CSV import, deactivation revocation, audit logs, and RBAC', async () => {
  const srv = await startTestServer();
  try {
    // Bootstrap admin + sample teacher/student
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

    // RBAC check: student & teacher cannot access admin institution routes
    for (const badToken of [studentToken, teacherToken]) {
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/admin/students`, {
            headers: { Authorization: `Bearer ${badToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/admin/batches`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${badToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Unauthorized Batch' }),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/admin/audit-logs`, {
            headers: { Authorization: `Bearer ${badToken}` },
          })
        ).status,
        403
      );
    }

    // Create batch & subject
    const batchRes = await fetch(`${srv.baseUrl}/api/admin/batches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Batch 2026-B', description: 'Afternoon cohort' }),
    });
    assert.equal(batchRes.status, 201);
    const batchId = ((await batchRes.json()) as { item: { id: string } }).item.id;

    const subjRes = await fetch(`${srv.baseUrl}/api/admin/subjects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Database Systems', code: 'CS301' }),
    });
    assert.equal(subjRes.status, 201);

    // Create student individually
    const stuRes = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Zainab Raza',
        email: 'zainab@inst.edu',
        studentNumber: 'STU-2026-002',
        password: 'StudentInit123!',
        batchId,
      }),
    });
    assert.equal(stuRes.status, 201);
    const stuId = ((await stuRes.json()) as { item: { id: string } }).item.id;

    // Duplicate student number rejected (409)
    const dupStuRes = await fetch(`${srv.baseUrl}/api/admin/students`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Clone',
        email: 'clone@inst.edu',
        studentNumber: 'STU-2026-002',
        password: 'StudentInit123!',
      }),
    });
    assert.equal(dupStuRes.status, 409);

    // CSV import: 1 valid row, 1 DB duplicate email, 1 unknown batch
    const csvRes = await fetch(`${srv.baseUrl}/api/admin/students/import-csv`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultPassword: 'CsvUserPass123!',
        csvText: [
          'full_name,email,student_number,batch',
          'Hassan Ali,hassan@inst.edu,STU-2026-003,Batch 2026-B',
          'Dup Zainab,zainab@inst.edu,STU-2026-004,Batch 2026-B',
          'Unknown Batch,nobatch@inst.edu,STU-2026-005,Batch-999',
        ].join('\n'),
      }),
    });
    assert.equal(csvRes.status, 201);
    const csvSummary = (await csvRes.json()) as {
      importedCount: number;
      skippedCount: number;
      errors: Array<{ row: number }>;
    };
    assert.equal(csvSummary.importedCount, 1);
    assert.equal(csvSummary.skippedCount, 2);
    assert.equal(csvSummary.errors.length, 2);

    // Imported student can sign in
    const importedLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'hassan@inst.edu', password: 'CsvUserPass123!' }),
    });
    assert.equal(importedLogin.status, 200);

    // Admin resets Zainab's password, and Zainab logs in with new password
    const resetRes = await fetch(`${srv.baseUrl}/api/admin/students/${stuId}/reset-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: 'NewZainabPassword123!' }),
    });
    assert.equal(resetRes.status, 200);

    const newLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zainab@inst.edu', password: 'NewZainabPassword123!' }),
    });
    assert.equal(newLogin.status, 200);
    const zainabToken = ((await newLogin.json()) as { token: string }).token;

    // Deactivating Zainab immediately revokes her active session
    const deactRes = await fetch(`${srv.baseUrl}/api/admin/students/${stuId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(deactRes.status, 200);
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/student/overview`, {
          headers: { Authorization: `Bearer ${zainabToken}` },
        })
      ).status,
      401
    );

    // Create teacher & verify audit logs recorded actions
    const tchRes = await fetch(`${srv.baseUrl}/api/admin/teachers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Prof. Kamran',
        email: 'kamran@inst.edu',
        employeeNumber: 'EMP-2002',
        password: 'TeacherPass123!',
      }),
    });
    assert.equal(tchRes.status, 201);

    const auditRes = await fetch(`${srv.baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(auditRes.status, 200);
    const audits = (await auditRes.json()) as { items: Array<{ action: string }> };
    const actions = new Set(audits.items.map((a) => a.action));
    assert.ok(actions.has('ADMIN_BATCH_CREATED'));
    assert.ok(actions.has('ADMIN_STUDENT_CREATED'));
    assert.ok(actions.has('ADMIN_STUDENTS_CSV_IMPORTED'));
    assert.ok(actions.has('ADMIN_STUDENT_PASSWORD_RESET'));
    assert.ok(actions.has('ADMIN_TEACHER_CREATED'));
  } finally {
    await srv.close();
  }
});
