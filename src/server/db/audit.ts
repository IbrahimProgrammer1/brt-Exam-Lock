import crypto from 'node:crypto';
import type { DbExecutor } from './client.ts';

export interface AuditLogInput {
  actorProfileId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(db: DbExecutor, entry: AuditLogInput): Promise<void> {
  await db.run(
    `INSERT INTO audit_logs (id, actor_profile_id, action, entity_type, entity_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(),
    entry.actorProfileId,
    entry.action,
    entry.entityType,
    entry.entityId,
    JSON.stringify(entry.metadata ?? {}),
    new Date().toISOString()
  );
}
