import { asc, desc } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { auditLogs, type AuditOutcome } from '../../db/schema.ts';
import { computeSha256 } from '../domain/similarity.ts';

export interface AuditEntryInput {
  actorUserId?: number | null;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId?: number | null;
  resourceName?: string | null;
  outcome: AuditOutcome;
  metadata?: Record<string, unknown> | null;
}

const GENESIS_HASH = '0'.repeat(64);

/**
 * Pure deterministic hash computation for a tamper-evident audit log entry.
 */
export function computeAuditEntryHash(input: {
  prevHash: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: number | null;
  resourceName: string | null;
  outcome: string;
}): string {
  const canonical = JSON.stringify({
    prevHash: input.prevHash,
    actorEmail: input.actorEmail,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    resourceName: input.resourceName,
    outcome: input.outcome,
  });
  return computeSha256(canonical);
}

class AuditService {
  async record(entry: AuditEntryInput): Promise<void> {
    try {
      const [latest] = await db
        .select({ entryHash: auditLogs.entryHash })
        .from(auditLogs)
        .orderBy(desc(auditLogs.id))
        .limit(1);

      const prevHash = latest?.entryHash || GENESIS_HASH;
      const entryHash = computeAuditEntryHash({
        prevHash,
        actorEmail: entry.actorEmail,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        resourceName: entry.resourceName ?? null,
        outcome: entry.outcome,
      });

      await db.insert(auditLogs).values({
        actorUserId: entry.actorUserId ?? null,
        actorEmail: entry.actorEmail,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        resourceName: entry.resourceName ?? null,
        outcome: entry.outcome,
        metadata: entry.metadata ?? null,
        prevHash,
        entryHash,
      });
    } catch (error) {
      console.error('Failed to write audit log:', error);
    }
  }

  /**
   * Walk the persisted audit log sequence from oldest hashed entry and verify
   * every SHA-256 chain link against stored prevHash/entryHash values.
   */
  async verifyChain() {
    const rows = await db
      .select()
      .from(auditLogs)
      .orderBy(asc(auditLogs.id));

    const hashedRows = rows.filter((r) => Boolean(r.entryHash));
    let expectedPrev = GENESIS_HASH;
    let verifiedCount = 0;

    for (let i = 0; i < hashedRows.length; i++) {
      const row = hashedRows[i];
      if (i === 0 && row.prevHash) {
        expectedPrev = row.prevHash;
      }

      if (row.prevHash !== expectedPrev) {
        return {
          valid: false,
          totalEntries: rows.length,
          hashedEntries: hashedRows.length,
          verifiedEntries: verifiedCount,
          brokenAtId: row.id,
          reason: `Chain break detected at audit entry #${row.id} (prevHash mismatch).`,
          headHash: hashedRows[hashedRows.length - 1]?.entryHash ?? null,
        };
      }

      const recomputed = computeAuditEntryHash({
        prevHash: row.prevHash ?? GENESIS_HASH,
        actorEmail: row.actorEmail,
        action: row.action,
        resourceType: row.resourceType,
        resourceId: row.resourceId ?? null,
        resourceName: row.resourceName ?? null,
        outcome: row.outcome,
      });

      if (recomputed !== row.entryHash) {
        return {
          valid: false,
          totalEntries: rows.length,
          hashedEntries: hashedRows.length,
          verifiedEntries: verifiedCount,
          brokenAtId: row.id,
          reason: `Tampered payload detected at audit entry #${row.id} (entryHash mismatch).`,
          headHash: hashedRows[hashedRows.length - 1]?.entryHash ?? null,
        };
      }

      expectedPrev = row.entryHash!;
      verifiedCount += 1;
    }

    return {
      valid: true,
      totalEntries: rows.length,
      hashedEntries: hashedRows.length,
      verifiedEntries: verifiedCount,
      brokenAtId: null,
      reason:
        hashedRows.length === 0
          ? 'No hashed entries yet — perform any workspace action to start the chain.'
          : `All ${verifiedCount} cryptographic hash-chain links verified intact.`,
      headHash: hashedRows[hashedRows.length - 1]?.entryHash ?? null,
    };
  }
}

export const auditService = new AuditService();

// Keep helper exported so callers can inspect genesis if needed
export { GENESIS_HASH };
