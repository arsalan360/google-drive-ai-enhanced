import { desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  blobs,
  files,
  fileVersions,
  folders,
  shareLinks,
} from '../../db/schema.ts';
import type { AppUser } from '../middleware/auth.ts';
import { getStorageProvider } from '../storage/storageProvider.ts';
import { aclService } from './aclService.ts';

export class TelemetryService {
  async getTelemetry(user: AppUser) {
    const readableFileIds = await aclService.listReadableFileIds(user);

    const storageDriver = getStorageProvider().driver;

    const [{ totalFolders }] = await db
      .select({ totalFolders: sql<number>`count(*)::int` })
      .from(folders)
      .where(eq(folders.isTrashed, false));

    let logicalBytes = 0;
    let encryptedCount = 0;
    let trashedFilesCount = 0;
    let totalVersions = 0;
    let dedupGroups: Array<{ sha256: string; fileCount: number; savedBytes: number; sampleName: string }> = [];

    if (readableFileIds.length > 0) {
      const fRows = await db
        .select({
          id: files.id,
          name: files.name,
          sha256: files.sha256,
          sizeBytes: files.sizeBytes,
          isEncrypted: files.isEncrypted,
          mimeType: files.mimeType,
        })
        .from(files)
        .where(inArray(files.id, readableFileIds));

      const verRows = await db
        .select({
          sizeBytes: fileVersions.sizeBytes,
          sha256: fileVersions.sha256,
        })
        .from(fileVersions)
        .where(inArray(fileVersions.fileId, readableFileIds));

      totalVersions = verRows.length;
      logicalBytes = verRows.reduce((acc, v) => acc + v.sizeBytes, 0);
      encryptedCount = fRows.filter((f) => f.isEncrypted).length;

      const bySha = new Map<string, { count: number; size: number; name: string }>();
      for (const f of fRows) {
        const entry = bySha.get(f.sha256) ?? { count: 0, size: f.sizeBytes, name: f.name };
        entry.count += 1;
        bySha.set(f.sha256, entry);
      }
      for (const [sha256, val] of bySha.entries()) {
        if (val.count > 1) {
          dedupGroups.push({
            sha256,
            fileCount: val.count,
            savedBytes: val.size * (val.count - 1),
            sampleName: val.name,
          });
        }
      }
      dedupGroups.sort((a, b) => b.savedBytes - a.savedBytes);
    }

    const [{ physicalBytes, uniqueBlobs }] = await db
      .select({
        physicalBytes: sql<number>`COALESCE(SUM(${blobs.sizeBytes}), 0)::bigint`,
        uniqueBlobs: sql<number>`count(*)::int`,
      })
      .from(blobs);

    const [{ activeLinks }] = await db
      .select({ activeLinks: sql<number>`count(*)::int` })
      .from(shareLinks)
      .where(eq(shareLinks.isRevoked, false));

    const [{ trashed }] = await db
      .select({ trashed: sql<number>`count(*)::int` })
      .from(files)
      .where(eq(files.isTrashed, true));
    trashedFilesCount = trashed;

    const physicalNum = Number(physicalBytes);
    const savedBytes = Math.max(0, logicalBytes - physicalNum);
    const dedupRatioPercent =
      logicalBytes > 0 ? Math.round((savedBytes / logicalBytes) * 100) : 0;

    return {
      storageDriver,
      totalFiles: readableFileIds.length,
      totalFolders,
      totalVersions,
      uniqueBlobs,
      logicalBytes,
      physicalBytes: physicalNum,
      savedBytes,
      dedupRatioPercent,
      encryptedCount,
      activeShareLinks: activeLinks,
      trashedFilesCount,
      dedupGroups: dedupGroups.slice(0, 8),
    };
  }

  async getAuditLogs(user: AppUser, limit = 100) {
    const safeLimit = Math.min(Math.max(limit, 1), 250);
    if (user.role === 'ADMIN') {
      return db
        .select()
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt))
        .limit(safeLimit);
    }
    return db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorUserId, user.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(safeLimit);
  }
}

export const telemetryService = new TelemetryService();
