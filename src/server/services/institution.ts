import crypto from 'node:crypto';
import type {
  AuditLogRecord,
  BatchRecord,
  ClassRecord,
  CsvImportResult,
  StudentRecord,
  SubjectRecord,
  TeacherRecord,
  UserRole,
} from '../../shared/types.ts';
import { hashPassword } from '../auth/crypto.ts';
import { writeAuditLog } from '../db/audit.ts';
import {
  parseJsonCol,
  toBool,
  withTransaction,
  type DbClient,
  type DbExecutor,
  type SqlParam,
} from '../db/client.ts';

export class DomainError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

// --- Pure CSV Parser (RFC-4180 style quote handling) ---
export interface ParsedCsvStudentRow {
  rowNumber: number;
  fullName: string;
  email: string;
  studentNumber: string;
  batchName: string;
  className: string;
  password: string;
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function parseStudentCsvText(csvText: string): {
  rows: ParsedCsvStudentRow[];
  parseErrors: Array<{ row: number; identifier: string; message: string }>;
} {
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length < 2) {
    throw new DomainError(400, 'CSV must include a header row and at least one student row.');
  }

  const headers = splitCsvLine(rawLines[0]!).map(normalizeHeader);
  const idxOf = (...aliases: string[]) => headers.findIndex((h) => aliases.includes(h));

  const nameIdx = idxOf('full_name', 'fullname', 'name', 'student_name');
  const emailIdx = idxOf('email', 'email_address');
  const numberIdx = idxOf('student_number', 'student_id', 'roll_number', 'id');
  const batchIdx = idxOf('batch', 'batch_name');
  const classIdx = idxOf('class', 'class_name');
  const passwordIdx = idxOf('password', 'initial_password');

  if (nameIdx === -1 || emailIdx === -1 || numberIdx === -1) {
    throw new DomainError(
      400,
      'CSV header must include full_name, email, and student_number columns.'
    );
  }

  const rows: ParsedCsvStudentRow[] = [];
  const parseErrors: Array<{ row: number; identifier: string; message: string }> = [];
  const seenEmails = new Set<string>();
  const seenNumbers = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const rowNumber = i + 1;
    const cols = splitCsvLine(rawLines[i]!);
    const fullName = (cols[nameIdx] ?? '').trim();
    const email = (cols[emailIdx] ?? '').trim().toLowerCase();
    const studentNumber = (cols[numberIdx] ?? '').trim();
    const batchName = batchIdx >= 0 ? (cols[batchIdx] ?? '').trim() : '';
    const className = classIdx >= 0 ? (cols[classIdx] ?? '').trim() : '';
    const password = passwordIdx >= 0 ? (cols[passwordIdx] ?? '').trim() : '';

    const identifier = studentNumber || email || `Row ${rowNumber}`;

    if (fullName.length < 2) {
      parseErrors.push({ row: rowNumber, identifier, message: 'Full name must be at least 2 characters.' });
      continue;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      parseErrors.push({ row: rowNumber, identifier, message: 'Invalid email address.' });
      continue;
    }
    if (studentNumber.length < 2) {
      parseErrors.push({ row: rowNumber, identifier, message: 'Student ID/number is required.' });
      continue;
    }
    if (password.length > 0 && password.length < 8) {
      parseErrors.push({
        row: rowNumber,
        identifier,
        message: 'Initial password must be at least 8 characters when specified.',
      });
      continue;
    }
    if (seenEmails.has(email)) {
      parseErrors.push({ row: rowNumber, identifier, message: `Duplicate email in CSV: ${email}` });
      continue;
    }
    if (seenNumbers.has(studentNumber.toLowerCase())) {
      parseErrors.push({
        row: rowNumber,
        identifier,
        message: `Duplicate student number in CSV: ${studentNumber}`,
      });
      continue;
    }

    seenEmails.add(email);
    seenNumbers.add(studentNumber.toLowerCase());
    rows.push({
      rowNumber,
      fullName,
      email,
      studentNumber,
      batchName,
      className,
      password,
    });
  }

  return { rows, parseErrors };
}

// --- Batches ---
export async function listBatches(db: DbExecutor): Promise<BatchRecord[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    description: string;
    is_active: number | boolean;
    student_count: number;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT b.id, b.name, b.description, b.is_active, b.created_at, b.updated_at,
            COUNT(s.id) AS student_count
     FROM batches b
     LEFT JOIN students s ON s.batch_id = b.id
     GROUP BY b.id
     ORDER BY b.name ASC`
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isActive: toBool(r.is_active),
    studentCount: Number(r.student_count),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function createBatch(
  db: DbClient,
  actorId: string,
  input: { name: string; description?: string }
): Promise<BatchRecord> {
  const name = input.name.trim();
  const description = (input.description ?? '').trim();
  const existing = await db.get<{ id: string }>(
    `SELECT id FROM batches WHERE LOWER(name) = LOWER(?)`,
    name
  );
  if (existing) {
    throw new DomainError(409, `Batch "${name}" already exists.`);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO batches (id, name, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, TRUE, ?, ?)`,
      id,
      name,
      description,
      now,
      now
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_BATCH_CREATED',
      entityType: 'batch',
      entityId: id,
      metadata: { name },
    });
  });

  return { id, name, description, isActive: true, studentCount: 0, createdAt: now, updatedAt: now };
}

export async function updateBatch(
  db: DbClient,
  actorId: string,
  batchId: string,
  input: { name?: string; description?: string; isActive?: boolean }
): Promise<BatchRecord> {
  const existing = await db.get<{
    id: string;
    name: string;
    description: string;
    is_active: number | boolean;
  }>(`SELECT id, name, description, is_active FROM batches WHERE id = ?`, batchId);
  if (!existing) {
    throw new DomainError(404, 'Batch not found.');
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextDescription =
    input.description !== undefined ? input.description.trim() : existing.description;
  const nextActive = input.isActive !== undefined ? input.isActive : toBool(existing.is_active);

  const conflict = await db.get<{ id: string }>(
    `SELECT id FROM batches WHERE LOWER(name) = LOWER(?) AND id != ?`,
    nextName,
    batchId
  );
  if (conflict) {
    throw new DomainError(409, `Another batch named "${nextName}" already exists.`);
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE batches SET name = ?, description = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      nextName,
      nextDescription,
      tx.bool(nextActive),
      now,
      batchId
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_BATCH_UPDATED',
      entityType: 'batch',
      entityId: batchId,
      metadata: { name: nextName, isActive: nextActive },
    });
  });

  const batches = await listBatches(db);
  return batches.find((b) => b.id === batchId)!;
}

// --- Classes ---
export async function listClasses(db: DbExecutor): Promise<ClassRecord[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    description: string;
    is_active: number | boolean;
    student_count: number;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT c.id, c.name, c.description, c.is_active, c.created_at, c.updated_at,
            COUNT(s.id) AS student_count
     FROM classes c
     LEFT JOIN students s ON s.class_id = c.id
     GROUP BY c.id
     ORDER BY c.name ASC`
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isActive: toBool(r.is_active),
    studentCount: Number(r.student_count),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function createClass(
  db: DbClient,
  actorId: string,
  input: { name: string; description?: string }
): Promise<ClassRecord> {
  const name = input.name.trim();
  const description = (input.description ?? '').trim();
  const existing = await db.get<{ id: string }>(
    `SELECT id FROM classes WHERE LOWER(name) = LOWER(?)`,
    name
  );
  if (existing) {
    throw new DomainError(409, `Class "${name}" already exists.`);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO classes (id, name, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, TRUE, ?, ?)`,
      id,
      name,
      description,
      now,
      now
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_CLASS_CREATED',
      entityType: 'class',
      entityId: id,
      metadata: { name },
    });
  });

  return { id, name, description, isActive: true, studentCount: 0, createdAt: now, updatedAt: now };
}

export async function updateClass(
  db: DbClient,
  actorId: string,
  classId: string,
  input: { name?: string; description?: string; isActive?: boolean }
): Promise<ClassRecord> {
  const existing = await db.get<{
    id: string;
    name: string;
    description: string;
    is_active: number | boolean;
  }>(`SELECT id, name, description, is_active FROM classes WHERE id = ?`, classId);
  if (!existing) {
    throw new DomainError(404, 'Class not found.');
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextDescription =
    input.description !== undefined ? input.description.trim() : existing.description;
  const nextActive = input.isActive !== undefined ? input.isActive : toBool(existing.is_active);

  const conflict = await db.get<{ id: string }>(
    `SELECT id FROM classes WHERE LOWER(name) = LOWER(?) AND id != ?`,
    nextName,
    classId
  );
  if (conflict) {
    throw new DomainError(409, `Another class named "${nextName}" already exists.`);
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE classes SET name = ?, description = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      nextName,
      nextDescription,
      tx.bool(nextActive),
      now,
      classId
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_CLASS_UPDATED',
      entityType: 'class',
      entityId: classId,
      metadata: { name: nextName, isActive: nextActive },
    });
  });

  const classes = await listClasses(db);
  return classes.find((c) => c.id === classId)!;
}

// --- Subjects ---
export async function listSubjects(db: DbExecutor): Promise<SubjectRecord[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    code: string | null;
    description: string;
    created_at: string;
    updated_at: string;
  }>(`SELECT id, name, code, description, created_at, updated_at FROM subjects ORDER BY name ASC`);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    description: r.description,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function createSubject(
  db: DbClient,
  actorId: string,
  input: { name: string; code?: string | null; description?: string }
): Promise<SubjectRecord> {
  const name = input.name.trim();
  const code = input.code && input.code.trim().length > 0 ? input.code.trim().toUpperCase() : null;
  const description = (input.description ?? '').trim();

  if (await db.get(`SELECT id FROM subjects WHERE LOWER(name) = LOWER(?)`, name)) {
    throw new DomainError(409, `Subject "${name}" already exists.`);
  }
  if (code && (await db.get(`SELECT id FROM subjects WHERE UPPER(code) = ?`, code))) {
    throw new DomainError(409, `Subject code "${code}" is already in use.`);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO subjects (id, name, code, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      name,
      code,
      description,
      now,
      now
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_SUBJECT_CREATED',
      entityType: 'subject',
      entityId: id,
      metadata: { name, code },
    });
  });

  return { id, name, code, description, createdAt: now, updatedAt: now };
}

export async function updateSubject(
  db: DbClient,
  actorId: string,
  subjectId: string,
  input: { name?: string; code?: string | null; description?: string }
): Promise<SubjectRecord> {
  const existing = await db.get<{
    id: string;
    name: string;
    code: string | null;
    description: string;
  }>(`SELECT id, name, code, description FROM subjects WHERE id = ?`, subjectId);
  if (!existing) {
    throw new DomainError(404, 'Subject not found.');
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextCode =
    input.code !== undefined
      ? input.code && input.code.trim().length > 0
        ? input.code.trim().toUpperCase()
        : null
      : existing.code;
  const nextDescription =
    input.description !== undefined ? input.description.trim() : existing.description;

  if (
    await db.get(`SELECT id FROM subjects WHERE LOWER(name) = LOWER(?) AND id != ?`, nextName, subjectId)
  ) {
    throw new DomainError(409, `Another subject named "${nextName}" already exists.`);
  }
  if (
    nextCode &&
    (await db.get(`SELECT id FROM subjects WHERE UPPER(code) = ? AND id != ?`, nextCode, subjectId))
  ) {
    throw new DomainError(409, `Another subject already uses code "${nextCode}".`);
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE subjects SET name = ?, code = ?, description = ?, updated_at = ? WHERE id = ?`,
      nextName,
      nextCode,
      nextDescription,
      now,
      subjectId
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_SUBJECT_UPDATED',
      entityType: 'subject',
      entityId: subjectId,
      metadata: { name: nextName, code: nextCode },
    });
  });

  const subjects = await listSubjects(db);
  return subjects.find((s) => s.id === subjectId)!;
}

// --- Students ---
export async function listStudents(
  db: DbExecutor,
  filters?: { search?: string; batchId?: string; status?: 'all' | 'active' | 'inactive' }
): Promise<StudentRecord[]> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.search && filters.search.trim().length > 0) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(`(LOWER(p.full_name) LIKE ? OR LOWER(p.email) LIKE ? OR LOWER(s.student_number) LIKE ?)`);
    params.push(q, q, q);
  }
  if (filters?.batchId && filters.batchId !== 'all') {
    clauses.push(`s.batch_id = ?`);
    params.push(filters.batchId);
  }
  if (filters?.status === 'active') {
    clauses.push(`p.is_active = TRUE`);
  } else if (filters?.status === 'inactive') {
    clauses.push(`p.is_active = FALSE`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<{
    id: string;
    profile_id: string;
    full_name: string;
    email: string;
    student_number: string;
    batch_id: string | null;
    batch_name: string | null;
    class_id: string | null;
    class_name: string | null;
    is_active: number | boolean;
    created_at: string;
  }>(
    `SELECT s.id, s.profile_id, p.full_name, p.email, s.student_number,
            s.batch_id, b.name AS batch_name,
            s.class_id, c.name AS class_name,
            p.is_active, s.created_at
     FROM students s
     JOIN profiles p ON p.id = s.profile_id
     LEFT JOIN batches b ON b.id = s.batch_id
     LEFT JOIN classes c ON c.id = s.class_id
     ${whereSql}
     ORDER BY s.created_at DESC, p.full_name ASC`,
    ...params
  );

  return rows.map((r) => ({
    id: r.id,
    profileId: r.profile_id,
    fullName: r.full_name,
    email: r.email,
    studentNumber: r.student_number,
    batchId: r.batch_id,
    batchName: r.batch_name,
    classId: r.class_id,
    className: r.class_name,
    isActive: toBool(r.is_active),
    createdAt: r.created_at,
  }));
}

export async function createStudent(
  db: DbClient,
  actorId: string,
  input: {
    fullName: string;
    email: string;
    studentNumber: string;
    password: string;
    batchId?: string | null;
    classId?: string | null;
  }
): Promise<StudentRecord> {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const studentNumber = input.studentNumber.trim();
  const batchId = input.batchId || null;
  const classId = input.classId || null;

  if (await db.get(`SELECT id FROM profiles WHERE email = ?`, email)) {
    throw new DomainError(409, `Email "${email}" is already registered.`);
  }
  if (await db.get(`SELECT id FROM students WHERE LOWER(student_number) = LOWER(?)`, studentNumber)) {
    throw new DomainError(409, `Student ID "${studentNumber}" is already assigned.`);
  }
  if (batchId && !(await db.get(`SELECT id FROM batches WHERE id = ?`, batchId))) {
    throw new DomainError(400, 'Selected batch does not exist.');
  }
  if (classId && !(await db.get(`SELECT id FROM classes WHERE id = ?`, classId))) {
    throw new DomainError(400, 'Selected class does not exist.');
  }

  const passwordHash = await hashPassword(input.password);
  const profileId = crypto.randomUUID();
  const studentId = crypto.randomUUID();
  const now = new Date().toISOString();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
       VALUES (?, 'student', ?, ?, ?, TRUE, ?, ?)`,
      profileId,
      fullName,
      email,
      passwordHash,
      now,
      now
    );

    await tx.run(
      `INSERT INTO students (id, profile_id, student_number, batch_id, class_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      studentId,
      profileId,
      studentNumber,
      batchId,
      classId,
      now
    );

    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_STUDENT_CREATED',
      entityType: 'student',
      entityId: studentId,
      metadata: { email, studentNumber, batchId, classId },
    });
  });

  const students = await listStudents(db);
  return students.find((s) => s.id === studentId)!;
}

export async function updateStudent(
  db: DbClient,
  actorId: string,
  studentId: string,
  input: {
    fullName?: string;
    email?: string;
    studentNumber?: string;
    batchId?: string | null;
    classId?: string | null;
    isActive?: boolean;
  }
): Promise<StudentRecord> {
  const existing = await db.get<{
    id: string;
    profile_id: string;
    full_name: string;
    email: string;
    student_number: string;
    batch_id: string | null;
    class_id: string | null;
    is_active: number | boolean;
  }>(
    `SELECT s.id, s.profile_id, p.full_name, p.email, s.student_number, s.batch_id, s.class_id, p.is_active
     FROM students s
     JOIN profiles p ON p.id = s.profile_id
     WHERE s.id = ?`,
    studentId
  );

  if (!existing) {
    throw new DomainError(404, 'Student not found.');
  }

  const nextName = input.fullName !== undefined ? input.fullName.trim() : existing.full_name;
  const nextEmail = input.email !== undefined ? input.email.trim().toLowerCase() : existing.email;
  const nextNumber =
    input.studentNumber !== undefined ? input.studentNumber.trim() : existing.student_number;
  const nextBatchId = input.batchId !== undefined ? input.batchId || null : existing.batch_id;
  const nextClassId = input.classId !== undefined ? input.classId || null : existing.class_id;
  const nextActive = input.isActive !== undefined ? input.isActive : toBool(existing.is_active);

  if (
    await db.get(`SELECT id FROM profiles WHERE email = ? AND id != ?`, nextEmail, existing.profile_id)
  ) {
    throw new DomainError(409, `Email "${nextEmail}" is already used by another account.`);
  }
  if (
    await db.get(
      `SELECT id FROM students WHERE LOWER(student_number) = LOWER(?) AND id != ?`,
      nextNumber,
      studentId
    )
  ) {
    throw new DomainError(409, `Student ID "${nextNumber}" is already assigned to another student.`);
  }
  if (nextBatchId && !(await db.get(`SELECT id FROM batches WHERE id = ?`, nextBatchId))) {
    throw new DomainError(400, 'Selected batch does not exist.');
  }
  if (nextClassId && !(await db.get(`SELECT id FROM classes WHERE id = ?`, nextClassId))) {
    throw new DomainError(400, 'Selected class does not exist.');
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE profiles SET full_name = ?, email = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      nextName,
      nextEmail,
      tx.bool(nextActive),
      now,
      existing.profile_id
    );

    await tx.run(
      `UPDATE students SET student_number = ?, batch_id = ?, class_id = ? WHERE id = ?`,
      nextNumber,
      nextBatchId,
      nextClassId,
      studentId
    );

    if (!nextActive) {
      await tx.run(
        `UPDATE auth_sessions SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL`,
        now,
        existing.profile_id
      );
    }

    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_STUDENT_UPDATED',
      entityType: 'student',
      entityId: studentId,
      metadata: { email: nextEmail, studentNumber: nextNumber, isActive: nextActive },
    });
  });

  const students = await listStudents(db);
  return students.find((s) => s.id === studentId)!;
}

export async function resetStudentPassword(
  db: DbClient,
  actorId: string,
  studentId: string,
  newPassword: string
): Promise<void> {
  const existing = await db.get<{
    id: string;
    profile_id: string;
    student_number: string;
  }>(`SELECT id, profile_id, student_number FROM students WHERE id = ?`, studentId);
  if (!existing) {
    throw new DomainError(404, 'Student not found.');
  }

  const passwordHash = await hashPassword(newPassword);
  const now = new Date().toISOString();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?`,
      passwordHash,
      now,
      existing.profile_id
    );
    await tx.run(
      `UPDATE auth_sessions SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL`,
      now,
      existing.profile_id
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_STUDENT_PASSWORD_RESET',
      entityType: 'student',
      entityId: studentId,
      metadata: { studentNumber: existing.student_number },
    });
  });
}

export async function importStudentsCsv(
  db: DbClient,
  actorId: string,
  csvText: string,
  defaultPassword: string
): Promise<CsvImportResult> {
  if (defaultPassword.length < 8) {
    throw new DomainError(400, 'Default initial password for CSV rows must be at least 8 characters.');
  }

  const { rows, parseErrors } = parseStudentCsvText(csvText);
  const errors = [...parseErrors];
  let importedCount = 0;

  const defaultPasswordHash = await hashPassword(defaultPassword);

  const [batches, classes] = await Promise.all([listBatches(db), listClasses(db)]);
  const batchMap = new Map<string, string>();
  for (const b of batches) {
    batchMap.set(b.name.toLowerCase(), b.id);
  }
  const classMap = new Map<string, string>();
  for (const c of classes) {
    classMap.set(c.name.toLowerCase(), c.id);
  }

  const preparedRows: Array<{
    row: ParsedCsvStudentRow;
    passwordHash: string;
    batchId: string | null;
    classId: string | null;
  }> = [];

  for (const row of rows) {
    const emailConflict = await db.get(`SELECT id FROM profiles WHERE email = ?`, row.email);
    if (emailConflict) {
      errors.push({
        row: row.rowNumber,
        identifier: row.studentNumber,
        message: `Email "${row.email}" already exists in database.`,
      });
      continue;
    }

    const numberConflict = await db.get(
      `SELECT id FROM students WHERE LOWER(student_number) = LOWER(?)`,
      row.studentNumber
    );
    if (numberConflict) {
      errors.push({
        row: row.rowNumber,
        identifier: row.studentNumber,
        message: `Student ID "${row.studentNumber}" already exists in database.`,
      });
      continue;
    }

    let batchId: string | null = null;
    if (row.batchName) {
      batchId = batchMap.get(row.batchName.toLowerCase()) ?? null;
      if (!batchId) {
        errors.push({
          row: row.rowNumber,
          identifier: row.studentNumber,
          message: `Unknown batch "${row.batchName}". Create the batch first.`,
        });
        continue;
      }
    }

    let classId: string | null = null;
    if (row.className) {
      classId = classMap.get(row.className.toLowerCase()) ?? null;
      if (!classId) {
        errors.push({
          row: row.rowNumber,
          identifier: row.studentNumber,
          message: `Unknown class "${row.className}". Create the class first.`,
        });
        continue;
      }
    }

    const pwHash = row.password ? await hashPassword(row.password) : defaultPasswordHash;
    preparedRows.push({ row, passwordHash: pwHash, batchId, classId });
  }

  if (preparedRows.length > 0) {
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      for (const item of preparedRows) {
        const profileId = crypto.randomUUID();
        const studentId = crypto.randomUUID();
        await tx.run(
          `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
           VALUES (?, 'student', ?, ?, ?, TRUE, ?, ?)`,
          profileId,
          item.row.fullName,
          item.row.email,
          item.passwordHash,
          now,
          now
        );
        await tx.run(
          `INSERT INTO students (id, profile_id, student_number, batch_id, class_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          studentId,
          profileId,
          item.row.studentNumber,
          item.batchId,
          item.classId,
          now
        );
        importedCount += 1;
      }

      await writeAuditLog(tx, {
        actorProfileId: actorId,
        action: 'ADMIN_STUDENTS_CSV_IMPORTED',
        entityType: 'student',
        entityId: 'bulk_import',
        metadata: {
          importedCount,
          errorCount: errors.length,
        },
      });
    });
  }

  const totalRows = rows.length + parseErrors.length;
  return {
    totalRows,
    importedCount,
    skippedCount: totalRows - importedCount,
    errors,
  };
}

// --- Teachers ---
export async function listTeachers(
  db: DbExecutor,
  filters?: { search?: string; status?: 'all' | 'active' | 'inactive' }
): Promise<TeacherRecord[]> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.search && filters.search.trim().length > 0) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      `(LOWER(p.full_name) LIKE ? OR LOWER(p.email) LIKE ? OR LOWER(COALESCE(t.employee_number, '')) LIKE ?)`
    );
    params.push(q, q, q);
  }
  if (filters?.status === 'active') {
    clauses.push(`p.is_active = TRUE`);
  } else if (filters?.status === 'inactive') {
    clauses.push(`p.is_active = FALSE`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<{
    id: string;
    profile_id: string;
    full_name: string;
    email: string;
    employee_number: string | null;
    is_active: number | boolean;
    assigned_exam_count: number;
    created_at: string;
  }>(
    `SELECT t.id, t.profile_id, p.full_name, p.email, t.employee_number, p.is_active, t.created_at,
            COUNT(tea.id) AS assigned_exam_count
     FROM teachers t
     JOIN profiles p ON p.id = t.profile_id
     LEFT JOIN teacher_exam_assignments tea ON tea.teacher_id = t.id
     ${whereSql}
     GROUP BY t.id, p.id
     ORDER BY t.created_at DESC, p.full_name ASC`,
    ...params
  );

  return rows.map((r) => ({
    id: r.id,
    profileId: r.profile_id,
    fullName: r.full_name,
    email: r.email,
    employeeNumber: r.employee_number,
    isActive: toBool(r.is_active),
    assignedExamCount: Number(r.assigned_exam_count),
    createdAt: r.created_at,
  }));
}

export async function createTeacher(
  db: DbClient,
  actorId: string,
  input: { fullName: string; email: string; employeeNumber?: string | null; password: string }
): Promise<TeacherRecord> {
  const fullName = input.fullName.trim();
  const email = input.email.trim().toLowerCase();
  const employeeNumber =
    input.employeeNumber && input.employeeNumber.trim().length > 0
      ? input.employeeNumber.trim()
      : null;

  if (await db.get(`SELECT id FROM profiles WHERE email = ?`, email)) {
    throw new DomainError(409, `Email "${email}" is already registered.`);
  }
  if (
    employeeNumber &&
    (await db.get(`SELECT id FROM teachers WHERE LOWER(employee_number) = LOWER(?)`, employeeNumber))
  ) {
    throw new DomainError(409, `Employee number "${employeeNumber}" is already assigned.`);
  }

  const passwordHash = await hashPassword(input.password);
  const profileId = crypto.randomUUID();
  const teacherId = crypto.randomUUID();
  const now = new Date().toISOString();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `INSERT INTO profiles (id, role, full_name, email, password_hash, is_active, created_at, updated_at)
       VALUES (?, 'teacher', ?, ?, ?, TRUE, ?, ?)`,
      profileId,
      fullName,
      email,
      passwordHash,
      now,
      now
    );

    await tx.run(
      `INSERT INTO teachers (id, profile_id, employee_number, created_at)
       VALUES (?, ?, ?, ?)`,
      teacherId,
      profileId,
      employeeNumber,
      now
    );

    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_TEACHER_CREATED',
      entityType: 'teacher',
      entityId: teacherId,
      metadata: { email, employeeNumber },
    });
  });

  const teachers = await listTeachers(db);
  return teachers.find((t) => t.id === teacherId)!;
}

export async function updateTeacher(
  db: DbClient,
  actorId: string,
  teacherId: string,
  input: { fullName?: string; email?: string; employeeNumber?: string | null; isActive?: boolean }
): Promise<TeacherRecord> {
  const existing = await db.get<{
    id: string;
    profile_id: string;
    full_name: string;
    email: string;
    employee_number: string | null;
    is_active: number | boolean;
  }>(
    `SELECT t.id, t.profile_id, p.full_name, p.email, t.employee_number, p.is_active
     FROM teachers t
     JOIN profiles p ON p.id = t.profile_id
     WHERE t.id = ?`,
    teacherId
  );
  if (!existing) {
    throw new DomainError(404, 'Teacher not found.');
  }

  const nextName = input.fullName !== undefined ? input.fullName.trim() : existing.full_name;
  const nextEmail = input.email !== undefined ? input.email.trim().toLowerCase() : existing.email;
  const nextEmp =
    input.employeeNumber !== undefined
      ? input.employeeNumber && input.employeeNumber.trim().length > 0
        ? input.employeeNumber.trim()
        : null
      : existing.employee_number;
  const nextActive = input.isActive !== undefined ? input.isActive : toBool(existing.is_active);

  if (
    await db.get(`SELECT id FROM profiles WHERE email = ? AND id != ?`, nextEmail, existing.profile_id)
  ) {
    throw new DomainError(409, `Email "${nextEmail}" is already used by another account.`);
  }
  if (
    nextEmp &&
    (await db.get(
      `SELECT id FROM teachers WHERE LOWER(employee_number) = LOWER(?) AND id != ?`,
      nextEmp,
      teacherId
    ))
  ) {
    throw new DomainError(409, `Employee number "${nextEmp}" is already assigned.`);
  }

  const now = new Date().toISOString();
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE profiles SET full_name = ?, email = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      nextName,
      nextEmail,
      tx.bool(nextActive),
      now,
      existing.profile_id
    );

    await tx.run(`UPDATE teachers SET employee_number = ? WHERE id = ?`, nextEmp, teacherId);

    if (!nextActive) {
      await tx.run(
        `UPDATE auth_sessions SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL`,
        now,
        existing.profile_id
      );
    }

    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_TEACHER_UPDATED',
      entityType: 'teacher',
      entityId: teacherId,
      metadata: { email: nextEmail, employeeNumber: nextEmp, isActive: nextActive },
    });
  });

  const teachers = await listTeachers(db);
  return teachers.find((t) => t.id === teacherId)!;
}

export async function resetTeacherPassword(
  db: DbClient,
  actorId: string,
  teacherId: string,
  newPassword: string
): Promise<void> {
  const existing = await db.get<{ id: string; profile_id: string }>(
    `SELECT id, profile_id FROM teachers WHERE id = ?`,
    teacherId
  );
  if (!existing) {
    throw new DomainError(404, 'Teacher not found.');
  }

  const passwordHash = await hashPassword(newPassword);
  const now = new Date().toISOString();

  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?`,
      passwordHash,
      now,
      existing.profile_id
    );
    await tx.run(
      `UPDATE auth_sessions SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL`,
      now,
      existing.profile_id
    );
    await writeAuditLog(tx, {
      actorProfileId: actorId,
      action: 'ADMIN_TEACHER_PASSWORD_RESET',
      entityType: 'teacher',
      entityId: teacherId,
    });
  });
}

// --- Audit Logs ---
export async function listAuditLogs(
  db: DbExecutor,
  filters?: { limit?: number; action?: string; search?: string }
): Promise<AuditLogRecord[]> {
  const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 500);
  const clauses: string[] = [];
  const params: SqlParam[] = [];

  if (filters?.action && filters.action !== 'all') {
    clauses.push(`a.action = ?`);
    params.push(filters.action);
  }
  if (filters?.search && filters.search.trim().length > 0) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      `(LOWER(a.action) LIKE ? OR LOWER(a.entity_type) LIKE ? OR LOWER(COALESCE(p.email, '')) LIKE ? OR LOWER(COALESCE(p.full_name, '')) LIKE ?)`
    );
    params.push(q, q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(limit);

  const rows = await db.all<{
    id: string;
    actor_profile_id: string | null;
    actor_name: string | null;
    actor_email: string | null;
    actor_role: UserRole | null;
    action: string;
    entity_type: string;
    entity_id: string;
    metadata_json: unknown;
    created_at: string;
  }>(
    `SELECT a.id, a.actor_profile_id, p.full_name AS actor_name, p.email AS actor_email, p.role AS actor_role,
            a.action, a.entity_type, a.entity_id, a.metadata_json, a.created_at
     FROM audit_logs a
     LEFT JOIN profiles p ON p.id = a.actor_profile_id
     ${whereSql}
     ORDER BY a.created_at DESC
     LIMIT ?`,
    ...params
  );

  return rows.map((r) => ({
    id: r.id,
    actorProfileId: r.actor_profile_id,
    actorName: r.actor_name,
    actorEmail: r.actor_email,
    actorRole: r.actor_role,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    metadata: parseJsonCol<Record<string, unknown>>(r.metadata_json, {}),
    createdAt: r.created_at,
  }));
}
