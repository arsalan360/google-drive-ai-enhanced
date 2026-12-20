import crypto from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  blobs,
  files,
  fileVersions,
  uploadSessions,
} from '../../db/schema.ts';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../domain/errors.ts';
import {
  computeSha256,
  computeSimHash,
  computeSimilarityPercent,
  isTextMimeType,
  sanitizeFileName,
} from '../domain/similarity.ts';
import { scanSensitiveContent } from '../domain/securityScanner.ts';
import type { AppUser } from '../middleware/auth.ts';
import { getStorageProvider } from '../storage/storageProvider.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';

export interface DuplicateMatch {
  fileId: number;
  fileName: string;
  matchType: 'EXACT_SHA256' | 'NEAR_DUPLICATE';
  similarityPercent: number;
  sizeBytes: number;
}

const NEAR_DUP_THRESHOLD = 72;

export class UploadService {
  async checkDuplicates(
    user: AppUser,
    input: { sha256: string; sampleText?: string; fileName?: string },
  ): Promise<{ exactMatches: DuplicateMatch[]; nearDuplicates: DuplicateMatch[] }> {
    const readableIds = await aclService.listReadableFileIds(user);
    if (readableIds.length === 0) {
      return { exactMatches: [], nearDuplicates: [] };
    }

    const candidates = await db
      .select({
        id: files.id,
        name: files.name,
        sha256: files.sha256,
        simhash: files.simhash,
        sizeBytes: files.sizeBytes,
        isEncrypted: files.isEncrypted,
      })
      .from(files)
      .where(and(inArray(files.id, readableIds), eq(files.isTrashed, false)));

    const exactMatches: DuplicateMatch[] = [];
    const nearDuplicates: DuplicateMatch[] = [];
    const lowerSha = input.sha256.toLowerCase();

    for (const row of candidates) {
      if (row.sha256.toLowerCase() === lowerSha) {
        exactMatches.push({
          fileId: row.id,
          fileName: row.name,
          matchType: 'EXACT_SHA256',
          similarityPercent: 100,
          sizeBytes: row.sizeBytes,
        });
      }
    }

    if (input.sampleText && input.sampleText.trim().length > 0) {
      const targetSimhash = computeSimHash(input.sampleText);
      if (targetSimhash) {
        for (const row of candidates) {
          if (row.isEncrypted || !row.simhash || row.sha256.toLowerCase() === lowerSha) {
            continue;
          }
          const similarity = computeSimilarityPercent(targetSimhash, row.simhash);
          if (similarity >= NEAR_DUP_THRESHOLD) {
            nearDuplicates.push({
              fileId: row.id,
              fileName: row.name,
              matchType: 'NEAR_DUPLICATE',
              similarityPercent: similarity,
              sizeBytes: row.sizeBytes,
            });
          }
        }
        nearDuplicates.sort((a, b) => b.similarityPercent - a.similarityPercent);
      }
    }

    return { exactMatches, nearDuplicates: nearDuplicates.slice(0, 5) };
  }

  async initSession(
    user: AppUser,
    input: {
      idempotencyKey: string;
      fileName: string;
      folderId?: number | null;
      targetFileId?: number | null;
      mimeType: string;
      totalSize: number;
      chunkSize: number;
      expectedSha256?: string | null;
      isEncrypted: boolean;
      encryptionMeta?: {
        alg: 'AES-GCM';
        iv: string;
        salt: string;
        iterations: number;
        originalMimeType: string;
        originalSize: number;
      } | null;
    },
  ) {
    if (user.role === 'VIEWER') {
      throw new ForbiddenError('Viewer accounts cannot upload files');
    }

    if (input.folderId) {
      await aclService.requireFolderAccess(input.folderId, user, 'WRITE');
    }
    if (input.targetFileId) {
      await aclService.requireFileAccess(input.targetFileId, user, 'WRITE');
    }

    // Idempotency: return existing session for the same (userId, idempotencyKey)
    const [existing] = await db
      .select()
      .from(uploadSessions)
      .where(
        and(
          eq(uploadSessions.userId, user.id),
          eq(uploadSessions.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);

    if (existing) {
      return {
        session: existing,
        reused: true,
      };
    }

    const totalChunks = Math.max(1, Math.ceil(input.totalSize / input.chunkSize));
    const safeName = sanitizeFileName(input.fileName);
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const [created] = await db
      .insert(uploadSessions)
      .values({
        id,
        userId: user.id,
        idempotencyKey: input.idempotencyKey,
        fileName: safeName,
        folderId: input.folderId ?? null,
        targetFileId: input.targetFileId ?? null,
        mimeType: input.mimeType,
        totalSize: input.totalSize,
        chunkSize: input.chunkSize,
        totalChunks,
        expectedSha256: input.expectedSha256?.toLowerCase() ?? null,
        receivedChunks: [],
        isEncrypted: input.isEncrypted,
        encryptionMeta: input.encryptionMeta ?? null,
        status: 'PENDING',
        expiresAt,
      })
      .returning();

    return { session: created, reused: false };
  }

  async uploadChunk(
    user: AppUser,
    sessionId: string,
    chunkIndex: number,
    data: Buffer,
  ) {
    const [session] = await db
      .select()
      .from(uploadSessions)
      .where(eq(uploadSessions.id, sessionId))
      .limit(1);

    if (!session) throw new NotFoundError('Upload session not found');
    if (session.userId !== user.id) {
      throw new ForbiddenError('Cannot upload chunks to another user session');
    }
    if (session.status !== 'PENDING') {
      return {
        sessionId: session.id,
        receivedChunks: session.receivedChunks,
        totalChunks: session.totalChunks,
        status: session.status,
        idempotent: true,
      };
    }
    if (chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      throw new ValidationError('Chunk index out of range');
    }
    if (data.length > session.chunkSize + 1024) {
      throw new ValidationError('Chunk exceeds configured chunk size');
    }

    const storage = getStorageProvider();
    const chunkKey = `chunks/${session.id}/${chunkIndex}.part`;
    await storage.putObject(chunkKey, data, 'application/octet-stream');

    const received = new Set(session.receivedChunks);
    received.add(chunkIndex);
    const updatedChunks = Array.from(received).sort((a, b) => a - b);

    await db
      .update(uploadSessions)
      .set({ receivedChunks: updatedChunks })
      .where(eq(uploadSessions.id, session.id));

    return {
      sessionId: session.id,
      chunkIndex,
      chunkSha256: computeSha256(data),
      receivedChunks: updatedChunks,
      totalChunks: session.totalChunks,
    };
  }

  async completeSession(
    user: AppUser,
    sessionId: string,
    options?: { note?: string },
  ) {
    const [session] = await db
      .select()
      .from(uploadSessions)
      .where(eq(uploadSessions.id, sessionId))
      .limit(1);

    if (!session) throw new NotFoundError('Upload session not found');
    if (session.userId !== user.id) {
      throw new ForbiddenError('Cannot finalize another user upload session');
    }

    // Idempotent completion: if already completed, return the previously created file
    if (session.status === 'COMPLETED' && session.resultingFileId) {
      const [existingFile] = await db
        .select()
        .from(files)
        .where(eq(files.id, session.resultingFileId))
        .limit(1);
      return {
        file: existingFile,
        deduplicated: false,
        idempotent: true,
        nearDuplicates: [] as DuplicateMatch[],
      };
    }

    if (session.receivedChunks.length < session.totalChunks) {
      throw new ConflictError(
        `Upload incomplete: received ${session.receivedChunks.length} of ${session.totalChunks} chunks`,
      );
    }

    const storage = getStorageProvider();
    const buffers: Buffer[] = [];
    for (let i = 0; i < session.totalChunks; i++) {
      const part = await storage.getObject(`chunks/${session.id}/${i}.part`);
      buffers.push(part);
    }
    const assembled = Buffer.concat(buffers);

    const sha256 = computeSha256(assembled);
    if (session.expectedSha256 && sha256 !== session.expectedSha256.toLowerCase()) {
      throw new ValidationError(
        `Checksum mismatch: expected ${session.expectedSha256.slice(0, 12)}..., got ${sha256.slice(0, 12)}...`,
      );
    }

    const isText =
      !session.isEncrypted && isTextMimeType(session.mimeType, session.fileName);
    const decodedText = isText ? assembled.toString('utf8').slice(0, 262144) : null;
    const textExcerpt = decodedText ? decodedText.slice(0, 4000) : null;
    const simhash = decodedText ? computeSimHash(decodedText) : null;
    const scanResult = decodedText
      ? scanSensitiveContent(decodedText)
      : { riskLevel: 'CLEAN' as const, findings: [] };

    // Check near-duplicate warnings BEFORE inserting the new record
    let nearDuplicates: DuplicateMatch[] = [];
    if (simhash) {
      const dupCheck = await this.checkDuplicates(user, {
        sha256,
        sampleText: decodedText ?? undefined,
        fileName: session.fileName,
      });
      nearDuplicates = dupCheck.nearDuplicates;
    }

    // Exact SHA-256 content-addressable deduplication
    const [existingBlob] = await db
      .select()
      .from(blobs)
      .where(eq(blobs.sha256, sha256))
      .limit(1);

    let blobId: number;
    let deduplicated = false;
    if (existingBlob) {
      blobId = existingBlob.id;
      deduplicated = true;
      await db
        .update(blobs)
        .set({ refCount: sql`${blobs.refCount} + 1` })
        .where(eq(blobs.id, existingBlob.id));
    } else {
      const storageKey = `blobs/${sha256.slice(0, 2)}/${sha256}`;
      await storage.putObject(storageKey, assembled, session.mimeType);
      const [insertedBlob] = await db
        .insert(blobs)
        .values({
          sha256,
          storageKey,
          sizeBytes: assembled.length,
          mimeType: session.mimeType,
          refCount: 1,
          simhash,
        })
        .returning();
      blobId = insertedBlob.id;
    }

    let fileRecord;
    let versionNumber = 1;

    if (session.targetFileId) {
      const { file } = await aclService.requireFileAccess(
        session.targetFileId,
        user,
        'WRITE',
      );
      const [{ maxVer }] = await db
        .select({
          maxVer: sql<number>`COALESCE(MAX(${fileVersions.versionNumber}), 0)::int`,
        })
        .from(fileVersions)
        .where(eq(fileVersions.fileId, file.id));
      versionNumber = maxVer + 1;

      const [ver] = await db
        .insert(fileVersions)
        .values({
          fileId: file.id,
          versionNumber,
          blobId,
          sizeBytes: assembled.length,
          sha256,
          uploadedById: user.id,
          textContent: decodedText,
          note: options?.note ?? `Version ${versionNumber}`,
          isEncrypted: session.isEncrypted,
          encryptionMeta: session.encryptionMeta,
        })
        .returning();

      const [updated] = await db
        .update(files)
        .set({
          currentVersionId: ver.id,
          sizeBytes: assembled.length,
          mimeType: session.mimeType,
          sha256,
          simhash,
          isEncrypted: session.isEncrypted,
          encryptionMeta: session.encryptionMeta,
          textExcerpt,
          riskLevel: scanResult.riskLevel,
          scanFindings: scanResult.findings,
          updatedAt: new Date(),
        })
        .where(eq(files.id, file.id))
        .returning();

      fileRecord = updated;
    } else {
      const [insertedFile] = await db
        .insert(files)
        .values({
          name: session.fileName,
          folderId: session.folderId,
          ownerId: user.id,
          mimeType: session.mimeType,
          sizeBytes: assembled.length,
          sha256,
          simhash,
          isEncrypted: session.isEncrypted,
          encryptionMeta: session.encryptionMeta,
          textExcerpt,
          riskLevel: scanResult.riskLevel,
          scanFindings: scanResult.findings,
        })
        .returning();

      const [ver] = await db
        .insert(fileVersions)
        .values({
          fileId: insertedFile.id,
          versionNumber: 1,
          blobId,
          sizeBytes: assembled.length,
          sha256,
          uploadedById: user.id,
          textContent: decodedText,
          note: options?.note ?? 'Initial upload',
          isEncrypted: session.isEncrypted,
          encryptionMeta: session.encryptionMeta,
        })
        .returning();

      const [finalized] = await db
        .update(files)
        .set({ currentVersionId: ver.id })
        .where(eq(files.id, insertedFile.id))
        .returning();

      fileRecord = finalized;
    }

    await db
      .update(uploadSessions)
      .set({ status: 'COMPLETED', resultingFileId: fileRecord.id })
      .where(eq(uploadSessions.id, session.id));

    // Clean up temporary chunks asynchronously
    for (let i = 0; i < session.totalChunks; i++) {
      await storage.deleteObject(`chunks/${session.id}/${i}.part`).catch(() => undefined);
    }

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: session.targetFileId ? 'FILE_VERSION_UPLOADED' : 'FILE_UPLOADED',
      resourceType: 'FILE',
      resourceId: fileRecord.id,
      resourceName: fileRecord.name,
      outcome: 'ALLOWED',
      metadata: {
        sha256,
        sizeBytes: assembled.length,
        versionNumber,
        deduplicated,
        isEncrypted: session.isEncrypted,
        nearDuplicateCount: nearDuplicates.length,
      },
    });

    return {
      file: fileRecord,
      versionNumber,
      deduplicated,
      idempotent: false,
      nearDuplicates,
      riskLevel: scanResult.riskLevel,
      scanFindings: scanResult.findings,
    };
  }
}

export const uploadService = new UploadService();
