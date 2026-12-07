import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../app.ts';
import { createSqliteDatabase } from '../db/sqlite.ts';
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './crypto.ts';

const TEST_SECRET = 'test-session-secret-with-more-than-32-chars';

test('scrypt password hashing verifies matching password and rejects wrong password', async () => {
  const hash = await hashPassword('CorrectHorseBattery99');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(await verifyPassword('CorrectHorseBattery99', hash), true);
  assert.equal(await verifyPassword('WrongPassword99', hash), false);
  assert.equal(await verifyPassword('CorrectHorseBattery99', 'invalid-format'), false);
});

test('session token signing rejects tampered or expired tokens', () => {
  const { token } = signSessionToken(
    { sub: 'user-1', jti: 'sess-1', role: 'student' },
    TEST_SECRET,
    60
  );
  const verified = verifySessionToken(token, TEST_SECRET);
  assert.ok(verified);
  assert.equal(verified?.sub, 'user-1');
  assert.equal(verified?.role, 'student');

  // Tamper signature
  const tampered = token.slice(0, -4) + 'AAAA';
  assert.equal(verifySessionToken(tampered, TEST_SECRET), null);

  // Wrong secret
  assert.equal(verifySessionToken(token, 'wrong-secret-000000000000000000'), null);

  // Expired token
  const { token: expired } = signSessionToken(
    { sub: 'user-1', jti: 'sess-2', role: 'admin' },
    TEST_SECRET,
    -10
  );
  assert.equal(verifySessionToken(expired, TEST_SECRET), null);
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
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    db,
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Phase 1 API integration: bootstrap lock, login, RBAC enforcement, deactivation, and logout', async () => {
  const srv = await startTestServer();
  try {
    // 1. Initial uninitialized status
    const statusRes1 = await fetch(`${srv.baseUrl}/api/auth/status`);
    assert.equal(statusRes1.status, 200);
    const status1 = (await statusRes1.json()) as { initialized: boolean };
    assert.equal(status1.initialized, false);

    // 2. Unauthenticated requests are rejected (401)
    assert.equal((await fetch(`${srv.baseUrl}/api/admin/overview`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/teacher/overview`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/student/overview`)).status, 401);

    // 3. First-run bootstrap creates admin + pilot teacher & student
    const bootRes = await fetch(`${srv.baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Test Admin',
        email: 'admin@examlock.local',
        password: 'AdminPassword123!',
        createSampleAccounts: true,
        samplePassword: 'PilotUser123!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootData = (await bootRes.json()) as { token: string; user: { role: string } };
    assert.equal(bootData.user.role, 'admin');

    // 4. Second bootstrap attempt is blocked (409)
    const bootRes2 = await fetch(`${srv.baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Rogue Admin',
        email: 'rogue@examlock.local',
        password: 'RoguePassword123!',
      }),
    });
    assert.equal(bootRes2.status, 409);

    // 5. Log in as Teacher and Student
    const teacherLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@examlock.local', password: 'PilotUser123!' }),
    });
    assert.equal(teacherLogin.status, 200);
    const teacherToken = ((await teacherLogin.json()) as { token: string }).token;

    const studentLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotUser123!' }),
    });
    assert.equal(studentLogin.status, 200);
    const studentData = (await studentLogin.json()) as { token: string; user: { id: string } };
    const studentToken = studentData.token;

    // 6. Strict RBAC matrix verification
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/admin/overview`, {
          headers: { Authorization: `Bearer ${bootData.token}` },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/teacher/overview`, {
          headers: { Authorization: `Bearer ${bootData.token}` },
        })
      ).status,
      403
    );

    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/teacher/overview`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/admin/overview`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).status,
      403
    );

    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/student/overview`, {
          headers: { Authorization: `Bearer ${studentToken}` },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/admin/overview`, {
          headers: { Authorization: `Bearer ${studentToken}` },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/teacher/overview`, {
          headers: { Authorization: `Bearer ${studentToken}` },
        })
      ).status,
      403
    );

    // 7. Logout revokes token server-side
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/teacher/overview`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).status,
      401
    );

    // 8. Inactive account cannot use existing token or log in again
    await srv.db.run(`UPDATE profiles SET is_active = FALSE WHERE id = ?`, studentData.user.id);
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/student/overview`, {
          headers: { Authorization: `Bearer ${studentToken}` },
        })
      ).status,
      401
    );
    const inactiveLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@examlock.local', password: 'PilotUser123!' }),
    });
    assert.equal(inactiveLogin.status, 403);
  } finally {
    await srv.close();
  }
});
