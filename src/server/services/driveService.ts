import { createTwoFilesPatch } from 'diff';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  blobs,
  files,
  fileVersions,
  folders,
  resourceShares,
  users,
} from '../../db/schema.ts';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../domain/errors.ts';
import {
  computeSha256,
  computeSimHash,
  sanitizeFileName,
} from '../domain/similarity.ts';
import { redactSensitiveContent, scanSensitiveContent } from '../domain/securityScanner.ts';
import type { AppUser } from '../middleware/auth.ts';
import { getStorageProvider } from '../storage/storageProvider.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';

export class DriveService {
  /**
   * Provision a clean starter workspace once for a brand-new user so previews,
   * version diffs, dedup, and AI Copilot citations are immediately explorable.
   */
  async seedStarterIfEmpty(user: AppUser): Promise<void> {
    const existingFolders = await db
      .select({ id: folders.id })
      .from(folders)
      .where(eq(folders.ownerId, user.id))
      .limit(1);
    const existingFiles = await db
      .select({ id: files.id })
      .from(files)
      .where(eq(files.ownerId, user.id))
      .limit(1);

    if (existingFolders.length > 0 || existingFiles.length > 0) return;

    const [engFolder] = await db
      .insert(folders)
      .values({ name: 'Architecture & Specs', ownerId: user.id })
      .returning();
    const [courseFolder] = await db
      .insert(folders)
      .values({ name: 'Course Deliverables', ownerId: user.id })
      .returning();

    const storage = getStorageProvider();

    const createTextFile = async (
      name: string,
      folderId: number,
      mimeType: string,
      versions: Array<{ content: string; note: string }>,
      isStarred = false,
    ) => {
      const latest = versions[versions.length - 1].content;
      const latestBuf = Buffer.from(latest, 'utf8');
      const latestSha = computeSha256(latestBuf);
      const latestSim = computeSimHash(latest);

      const [fileRow] = await db
        .insert(files)
        .values({
          name,
          folderId,
          ownerId: user.id,
          mimeType,
          sizeBytes: latestBuf.length,
          sha256: latestSha,
          simhash: latestSim,
          textExcerpt: latest.slice(0, 4000),
          isStarred,
        })
        .returning();

      let currentVersionId = 0;
      for (let i = 0; i < versions.length; i++) {
        const buf = Buffer.from(versions[i].content, 'utf8');
        const sha = computeSha256(buf);
        const sim = computeSimHash(versions[i].content);
        const [existingBlob] = await db
          .select()
          .from(blobs)
          .where(eq(blobs.sha256, sha))
          .limit(1);

        let blobId: number;
        if (existingBlob) {
          blobId = existingBlob.id;
          await db
            .update(blobs)
            .set({ refCount: sql`${blobs.refCount} + 1` })
            .where(eq(blobs.id, existingBlob.id));
        } else {
          const storageKey = `blobs/${sha.slice(0, 2)}/${sha}`;
          await storage.putObject(storageKey, buf, mimeType);
          const [b] = await db
            .insert(blobs)
            .values({
              sha256: sha,
              storageKey,
              sizeBytes: buf.length,
              mimeType,
              refCount: 1,
              simhash: sim,
            })
            .returning();
          blobId = b.id;
        }

        const [ver] = await db
          .insert(fileVersions)
          .values({
            fileId: fileRow.id,
            versionNumber: i + 1,
            blobId,
            sizeBytes: buf.length,
            sha256: sha,
            uploadedById: user.id,
            textContent: versions[i].content,
            note: versions[i].note,
          })
          .returning();
        currentVersionId = ver.id;
      }

      await db
        .update(files)
        .set({ currentVersionId })
        .where(eq(files.id, fileRow.id));
    };

    await createTextFile(
      'system-architecture.md',
      engFolder.id,
      'text/markdown',
      [
        {
          note: 'Initial architecture draft',
          content: `# VaultDrive Architecture Specification (v1)

## Core Layers
- API Routes: Input validation with Zod and error mapping.
- Service Layer: Business logic, deduplication, and ACL enforcement.
- Storage Adapter: IStorageProvider supporting S3/MinIO and local disk fallback.

## Upload Pipeline
Files are uploaded in chunks with idempotency keys and verified via SHA-256 digests.
`,
        },
        {
          note: 'Added AI Copilot policy gate & AES-GCM encryption spec',
          content: `# VaultDrive Architecture Specification (v2)

## Core Layers
- API Routes: Input validation with Zod and structured error mapping.
- Service Layer: Business logic, SHA-256 deduplication, SimHash checks, and centralized ACL enforcement.
- Storage Adapter: IStorageProvider interface supporting S3/MinIO and path-confined local disk fallback.

## Security & Extraordinary Features
1. Policy-Gated AI File Copilot: Filters all context by caller ACLs, provides source citations, logs every request, and requires dry-run confirmation before mutations.
2. Content-Addressable Deduplication: Exact SHA-256 blob reuse plus SimHash near-duplicate warnings.
3. Optional Client-Side Encryption: Zero-knowledge AES-256-GCM encryption via Web Crypto API before upload.
4. Expiring Share Links: SHA-256 hashed capability tokens with atomic view-count caps and expiration timestamps.

## Retention Policy
Soft-deleted items remain in Trash until explicitly restored or permanently deleted.
`,
        },
      ],
      true,
    );

    await createTextFile(
      'acl-matrix-policy.json',
      engFolder.id,
      'application/json',
      [
        {
          note: 'RBAC and resource-level ACL matrix',
          content: JSON.stringify(
            {
              roles: {
                ADMIN: ['read:all', 'write:all', 'share:all', 'audit:read'],
                EDITOR: ['read:owned_or_shared', 'write:owned_or_editor_share', 'upload:chunked'],
                VIEWER: ['read:owned_or_shared', 'download:allowed'],
              },
              shareLinkGuards: {
                hashAlgorithm: 'SHA-256',
                atomicViewIncrement: true,
                revocationSupported: true,
              },
              copilotPolicy: {
                respectCallerAcl: true,
                excludeEncryptedBodies: true,
                requireDryRunBeforeMutation: true,
              },
            },
            null,
            2,
          ),
        },
      ],
    );

    await createTextFile(
      'submission-checklist.txt',
      courseFolder.id,
      'text/plain',
      [
        {
          note: 'Final university deliverable checklist',
          content: `Software Construction & Development — Submission Checklist

[x] Clean layered architecture (domain, storage, services, middleware, API)
[x] PostgreSQL schema with normalized relations, indexes, and foreign keys
[x] Idempotent chunked upload sessions with SHA-256 checksum validation
[x] SHA-256 exact deduplication and SimHash near-duplicate warnings
[x] Optional client-side AES-256-GCM encryption before upload
[x] Expiring, view-capped share links with revocation
[x] Version history with unified line-by-line diffs
[x] Policy-gated AI File Copilot with ACL filtering, citations, and dry-run confirmation
[x] Append-only audit logs and storage telemetry
[x] Unit & integration test suite and Docker Compose configuration
`,
        },
      ],
    );
  }

  async listBreadcrumbs(folderId: number | null, user: AppUser) {
    const crumbs: Array<{ id: number; name: string }> = [];
    let currentId = folderId;
    const seen = new Set<number>();

    while (currentId !== null && !seen.has(currentId)) {
      seen.add(currentId);
      const { folder } = await aclService.requireFolderAccess(currentId, user, 'READ');
      crumbs.unshift({ id: folder.id, name: folder.name });
      currentId = folder.parentId;
    }

    return crumbs;
  }

  async listWorkspace(
    user: AppUser,
    query: {
      section: 'my-drive' | 'shared' | 'starred' | 'recent' | 'trash';
      folderId?: number;
      search?: string;
      sortBy: 'name' | 'updatedAt' | 'sizeBytes';
      sortDir: 'asc' | 'desc';
    },
  ) {
    if (query.folderId) {
      await aclService.requireFolderAccess(query.folderId, user, 'READ');
    }

    const searchLower = query.search?.trim().toLowerCase() ?? '';
    const isTrashedView = query.section === 'trash';

    const userShares = await db
      .select()
      .from(resourceShares)
      .where(
        or(
          eq(resourceShares.sharedWithUserId, user.id),
          eq(resourceShares.sharedWithEmail, user.email.toLowerCase()),
        ),
      );
    const sharedFileIds = new Set(
      userShares.filter((s) => s.resourceType === 'FILE').map((s) => s.resourceId),
    );
    const sharedFolderIds = new Set(
      userShares.filter((s) => s.resourceType === 'FOLDER').map((s) => s.resourceId),
    );

    const allOwners = await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users);
    const ownerMap = new Map(allOwners.map((u) => [u.id, u]));

    let folderRows = await db
      .select()
      .from(folders)
      .where(eq(folders.isTrashed, isTrashedView));

    let fileRows = await db
      .select()
      .from(files)
      .where(eq(files.isTrashed, isTrashedView));

    // ACL filter for caller
    const readableFileIds = new Set(
      isTrashedView
        ? fileRows
            .filter((f) => f.ownerId === user.id || user.role === 'ADMIN')
            .map((f) => f.id)
        : await aclService.listReadableFileIds(user),
    );

    const canSeeFolder = (f: typeof folderRows[number]) => {
      if (f.ownerId === user.id || user.role === 'ADMIN') return true;
      return !isTrashedView && sharedFolderIds.has(f.id);
    };

    folderRows = folderRows.filter(canSeeFolder);
    fileRows = fileRows.filter((f) => readableFileIds.has(f.id));

    if (searchLower) {
      folderRows = folderRows.filter((f) => f.name.toLowerCase().includes(searchLower));
      fileRows = fileRows.filter(
        (f) =>
          f.name.toLowerCase().includes(searchLower) ||
          (!f.isEncrypted && f.textExcerpt?.toLowerCase().includes(searchLower)),
      );
    } else if (query.folderId) {
      folderRows = folderRows.filter((f) => f.parentId === query.folderId);
      fileRows = fileRows.filter((f) => f.folderId === query.folderId);
    } else if (query.section === 'my-drive') {
      folderRows = folderRows.filter((f) => f.ownerId === user.id && f.parentId === null);
      fileRows = fileRows.filter((f) => f.ownerId === user.id && f.folderId === null);
    } else if (query.section === 'shared') {
      folderRows = folderRows.filter(
        (f) => f.ownerId !== user.id && sharedFolderIds.has(f.id),
      );
      fileRows = fileRows.filter(
        (f) => f.ownerId !== user.id && (sharedFileIds.has(f.id) || (f.folderId && sharedFolderIds.has(f.folderId))),
      );
    } else if (query.section === 'starred') {
      folderRows = folderRows.filter((f) => f.isStarred);
      fileRows = fileRows.filter((f) => f.isStarred);
    } else if (query.section === 'recent') {
      folderRows = [];
      fileRows = fileRows
        .sort((a, b) => b.lastAccessedAt.getTime() - a.lastAccessedAt.getTime())
        .slice(0, 30);
    } else if (query.section === 'trash') {
      folderRows = folderRows.filter(
        (f) => f.ownerId === user.id || user.role === 'ADMIN',
      );
      fileRows = fileRows.filter(
        (f) => f.ownerId === user.id || user.role === 'ADMIN',
      );
    }

    // Attach version counts and dedup indicators
    const fileIds = fileRows.map((f) => f.id);
    const versionCounts = new Map<number, number>();
    if (fileIds.length > 0) {
      const counts = await db
        .select({
          fileId: fileVersions.fileId,
          cnt: sql<number>`count(*)::int`,
        })
        .from(fileVersions)
        .where(inArray(fileVersions.fileId, fileIds))
        .groupBy(fileVersions.fileId);
      for (const c of counts) versionCounts.set(c.fileId, c.cnt);
    }

    const shaList = Array.from(new Set(fileRows.map((f) => f.sha256)));
    const blobRefCounts = new Map<string, number>();
    if (shaList.length > 0) {
      const bRows = await db
        .select({ sha256: blobs.sha256, refCount: blobs.refCount })
        .from(blobs)
        .where(inArray(blobs.sha256, shaList));
      for (const b of bRows) blobRefCounts.set(b.sha256, b.refCount);
    }

    const mult = query.sortDir === 'asc' ? 1 : -1;
    folderRows.sort((a, b) => {
      if (query.sortBy === 'name') return a.name.localeCompare(b.name) * mult;
      return (a.updatedAt.getTime() - b.updatedAt.getTime()) * mult;
    });

    fileRows.sort((a, b) => {
      if (query.sortBy === 'name') return a.name.localeCompare(b.name) * mult;
      if (query.sortBy === 'sizeBytes') return (a.sizeBytes - b.sizeBytes) * mult;
      return (a.updatedAt.getTime() - b.updatedAt.getTime()) * mult;
    });

    const breadcrumbs = query.folderId ? await this.listBreadcrumbs(query.folderId, user) : [];

    // All non-trashed writable folders for "Move to folder" dropdown
    const allMoveFolders = await db
      .select({ id: folders.id, name: folders.name, parentId: folders.parentId, ownerId: folders.ownerId })
      .from(folders)
      .where(and(eq(folders.isTrashed, false)));
    const moveTargets = allMoveFolders.filter(
      (f) => f.ownerId === user.id || user.role === 'ADMIN' || sharedFolderIds.has(f.id),
    );

    return {
      breadcrumbs,
      moveTargets: moveTargets.map(({ id, name, parentId }) => ({ id, name, parentId })),
      folders: folderRows.map((f) => ({
        ...f,
        ownerName: ownerMap.get(f.ownerId)?.name ?? 'Unknown',
        ownerEmail: ownerMap.get(f.ownerId)?.email ?? '',
        canWrite: f.ownerId === user.id || user.role === 'ADMIN',
      })),
      files: fileRows.map((f) => ({
        id: f.id,
        name: f.name,
        folderId: f.folderId,
        ownerId: f.ownerId,
        ownerName: ownerMap.get(f.ownerId)?.name ?? 'Unknown',
        ownerEmail: ownerMap.get(f.ownerId)?.email ?? '',
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        sha256: f.sha256,
        isEncrypted: f.isEncrypted,
        encryptionMeta: f.encryptionMeta,
        riskLevel: f.riskLevel,
        scanFindings: f.scanFindings,
        isStarred: f.isStarred,
        isTrashed: f.isTrashed,
        trashedAt: f.trashedAt,
        versionCount: versionCounts.get(f.id) ?? 1,
        blobRefCount: blobRefCounts.get(f.sha256) ?? 1,
        lastAccessedAt: f.lastAccessedAt,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
      })),
    };
  }

  async createFolder(user: AppUser, input: { name: string; parentId?: number | null }) {
    if (user.role === 'VIEWER') {
      throw new ForbiddenError('Viewer accounts cannot create folders');
    }
    if (input.parentId) {
      await aclService.requireFolderAccess(input.parentId, user, 'WRITE');
    }

    const safeName = sanitizeFileName(input.name);
    const [folder] = await db
      .insert(folders)
      .values({
        name: safeName,
        parentId: input.parentId ?? null,
        ownerId: user.id,
      })
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FOLDER_CREATED',
      resourceType: 'FOLDER',
      resourceId: folder.id,
      resourceName: folder.name,
      outcome: 'ALLOWED',
      metadata: { parentId: folder.parentId },
    });

    return folder;
  }

  async updateFolder(
    user: AppUser,
    folderId: number,
    input: { name?: string; parentId?: number | null; isStarred?: boolean },
  ) {
    const { folder } = await aclService.requireFolderAccess(folderId, user, 'WRITE');
    if (input.parentId === folderId) {
      throw new ValidationError('A folder cannot be moved into itself');
    }
    if (input.parentId) {
      await aclService.requireFolderAccess(input.parentId, user, 'WRITE');
    }

    const [updated] = await db
      .update(folders)
      .set({
        name: input.name ? sanitizeFileName(input.name) : folder.name,
        parentId: input.parentId !== undefined ? input.parentId : folder.parentId,
        isStarred: input.isStarred !== undefined ? input.isStarred : folder.isStarred,
        updatedAt: new Date(),
      })
      .where(eq(folders.id, folderId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FOLDER_UPDATED',
      resourceType: 'FOLDER',
      resourceId: updated.id,
      resourceName: updated.name,
      outcome: 'ALLOWED',
      metadata: input,
    });

    return updated;
  }

  async trashFolder(user: AppUser, folderId: number) {
    const { folder } = await aclService.requireFolderAccess(folderId, user, 'MANAGE');
    const [updated] = await db
      .update(folders)
      .set({ isTrashed: true, trashedAt: new Date(), updatedAt: new Date() })
      .where(eq(folders.id, folderId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FOLDER_TRASHED',
      resourceType: 'FOLDER',
      resourceId: folder.id,
      resourceName: folder.name,
      outcome: 'ALLOWED',
    });

    return updated;
  }

  async restoreFolder(user: AppUser, folderId: number) {
    const { folder } = await aclService.requireFolderAccess(folderId, user, 'MANAGE');
    const [updated] = await db
      .update(folders)
      .set({ isTrashed: false, trashedAt: null, updatedAt: new Date() })
      .where(eq(folders.id, folderId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FOLDER_RESTORED',
      resourceType: 'FOLDER',
      resourceId: folder.id,
      resourceName: folder.name,
      outcome: 'ALLOWED',
    });

    return updated;
  }

  async updateFile(
    user: AppUser,
    fileId: number,
    input: { name?: string; folderId?: number | null; isStarred?: boolean },
  ) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'WRITE');
    if (input.folderId) {
      await aclService.requireFolderAccess(input.folderId, user, 'WRITE');
    }

    const [updated] = await db
      .update(files)
      .set({
        name: input.name ? sanitizeFileName(input.name) : file.name,
        folderId: input.folderId !== undefined ? input.folderId : file.folderId,
        isStarred: input.isStarred !== undefined ? input.isStarred : file.isStarred,
        updatedAt: new Date(),
      })
      .where(eq(files.id, fileId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_UPDATED',
      resourceType: 'FILE',
      resourceId: updated.id,
      resourceName: updated.name,
      outcome: 'ALLOWED',
      metadata: input,
    });

    return updated;
  }

  async trashFile(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'WRITE');
    const [updated] = await db
      .update(files)
      .set({ isTrashed: true, trashedAt: new Date(), updatedAt: new Date() })
      .where(eq(files.id, fileId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_TRASHED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
    });

    return updated;
  }

  async restoreFile(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'WRITE');
    const [updated] = await db
      .update(files)
      .set({ isTrashed: false, trashedAt: null, updatedAt: new Date() })
      .where(eq(files.id, fileId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_RESTORED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
    });

    return updated;
  }

  async deleteFilePermanent(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'MANAGE');
    const versions = await db
      .select({ blobId: fileVersions.blobId })
      .from(fileVersions)
      .where(eq(fileVersions.fileId, fileId));

    await db.delete(files).where(eq(files.id, fileId));

    // Decrement blob reference counts and GC unreferenced blobs from object storage
    const storage = getStorageProvider();
    for (const v of versions) {
      const [blob] = await db
        .update(blobs)
        .set({ refCount: sql`GREATEST(${blobs.refCount} - 1, 0)` })
        .where(eq(blobs.id, v.blobId))
        .returning();
      if (blob && blob.refCount === 0) {
        await storage.deleteObject(blob.storageKey).catch(() => undefined);
        await db.delete(blobs).where(eq(blobs.id, blob.id));
      }
    }

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_DELETED_PERMANENT',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
    });
  }

  async deleteFolderPermanent(user: AppUser, folderId: number) {
    const { folder } = await aclService.requireFolderAccess(folderId, user, 'MANAGE');
    // Unlink children rather than losing user files silently
    await db
      .update(folders)
      .set({ parentId: null })
      .where(eq(folders.parentId, folderId));
    await db
      .update(files)
      .set({ folderId: null })
      .where(eq(files.folderId, folderId));
    await db.delete(folders).where(eq(folders.id, folderId));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FOLDER_DELETED_PERMANENT',
      resourceType: 'FOLDER',
      resourceId: folder.id,
      resourceName: folder.name,
      outcome: 'ALLOWED',
    });
  }

  async getFileDetailAndVersions(user: AppUser, fileId: number) {
    const { file, access } = await aclService.requireFileAccess(fileId, user, 'READ');

    await db
      .update(files)
      .set({ lastAccessedAt: new Date() })
      .where(eq(files.id, fileId));

    const versions = await db
      .select({
        id: fileVersions.id,
        versionNumber: fileVersions.versionNumber,
        sizeBytes: fileVersions.sizeBytes,
        sha256: fileVersions.sha256,
        note: fileVersions.note,
        isEncrypted: fileVersions.isEncrypted,
        hasTextDiff: sql<boolean>`${fileVersions.textContent} IS NOT NULL`,
        createdAt: fileVersions.createdAt,
        uploadedByEmail: users.email,
        uploadedByName: users.name,
      })
      .from(fileVersions)
      .innerJoin(users, eq(fileVersions.uploadedById, users.id))
      .where(eq(fileVersions.fileId, fileId))
      .orderBy(desc(fileVersions.versionNumber));

    return {
      file,
      access,
      versions,
      previewText: file.isEncrypted ? null : file.textExcerpt,
    };
  }

  async getFileBytes(user: AppUser, fileId: number, versionNumber?: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'READ');

    const condition = versionNumber
      ? and(eq(fileVersions.fileId, fileId), eq(fileVersions.versionNumber, versionNumber))
      : eq(fileVersions.id, file.currentVersionId ?? -1);

    const [version] = await db
      .select({
        version: fileVersions,
        blob: blobs,
      })
      .from(fileVersions)
      .innerJoin(blobs, eq(fileVersions.blobId, blobs.id))
      .where(condition)
      .limit(1);

    if (!version) throw new NotFoundError('File version not found');

    const storage = getStorageProvider();
    const data = await storage.getObject(version.blob.storageKey);

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_DOWNLOADED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
      metadata: { versionNumber: version.version.versionNumber, isEncrypted: file.isEncrypted },
    });

    return {
      file,
      version: version.version,
      blob: version.blob,
      data,
    };
  }

  async restoreVersion(user: AppUser, fileId: number, versionNumber: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'WRITE');

    const [target] = await db
      .select()
      .from(fileVersions)
      .where(
        and(eq(fileVersions.fileId, fileId), eq(fileVersions.versionNumber, versionNumber)),
      )
      .limit(1);
    if (!target) throw new NotFoundError('Version not found');

    const [{ maxVer }] = await db
      .select({
        maxVer: sql<number>`COALESCE(MAX(${fileVersions.versionNumber}), 0)::int`,
      })
      .from(fileVersions)
      .where(eq(fileVersions.fileId, fileId));

    const newVersionNumber = maxVer + 1;
    await db
      .update(blobs)
      .set({ refCount: sql`${blobs.refCount} + 1` })
      .where(eq(blobs.id, target.blobId));

    const [newVer] = await db
      .insert(fileVersions)
      .values({
        fileId,
        versionNumber: newVersionNumber,
        blobId: target.blobId,
        sizeBytes: target.sizeBytes,
        sha256: target.sha256,
        uploadedById: user.id,
        textContent: target.textContent,
        note: `Restored from v${versionNumber}`,
        isEncrypted: target.isEncrypted,
        encryptionMeta: target.encryptionMeta,
      })
      .returning();

    const [updated] = await db
      .update(files)
      .set({
        currentVersionId: newVer.id,
        sizeBytes: target.sizeBytes,
        sha256: target.sha256,
        isEncrypted: target.isEncrypted,
        encryptionMeta: target.encryptionMeta,
        textExcerpt: target.textContent ? target.textContent.slice(0, 4000) : null,
        updatedAt: new Date(),
      })
      .where(eq(files.id, fileId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_VERSION_RESTORED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
      metadata: { fromVersion: versionNumber, newVersionNumber },
    });

    return { file: updated, version: newVer };
  }

  async diffVersions(
    user: AppUser,
    fileId: number,
    fromVersion: number,
    toVersion: number,
  ) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'READ');
    if (file.isEncrypted) {
      throw new ValidationError('Server-side diffs are disabled for client-side encrypted files');
    }

    const rows = await db
      .select()
      .from(fileVersions)
      .where(
        and(
          eq(fileVersions.fileId, fileId),
          inArray(fileVersions.versionNumber, [fromVersion, toVersion]),
        ),
      );

    const vFrom = rows.find((r) => r.versionNumber === fromVersion);
    const vTo = rows.find((r) => r.versionNumber === toVersion);
    if (!vFrom || !vTo) {
      throw new NotFoundError('One or both requested versions were not found');
    }
    if (vFrom.textContent === null || vTo.textContent === null) {
      throw new ValidationError('Diff is only available for plain-text or code file versions');
    }

    const patch = createTwoFilesPatch(
      `${file.name} (v${fromVersion})`,
      `${file.name} (v${toVersion})`,
      vFrom.textContent,
      vTo.textContent,
      '',
      '',
      { context: 3 },
    );

    const lines = patch.split('\n');
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++;
      if (line.startsWith('-') && !line.startsWith('---')) removed++;
    }

    return {
      fileId,
      fileName: file.name,
      fromVersion,
      toVersion,
      added,
      removed,
      patch,
    };
  }

  /**
   * Scan a single readable file's latest version for secrets and PII.
   */
  async scanFile(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'READ');
    if (file.isEncrypted) {
      return {
        fileId: file.id,
        fileName: file.name,
        riskLevel: 'CLEAN' as const,
        findings: [],
        skippedReason: 'Client-side encrypted files cannot be inspected by the server.',
      };
    }

    const [currentVer] = await db
      .select()
      .from(fileVersions)
      .where(eq(fileVersions.id, file.currentVersionId ?? -1))
      .limit(1);

    const content = currentVer?.textContent ?? file.textExcerpt ?? '';
    const result = scanSensitiveContent(content);

    await db
      .update(files)
      .set({
        riskLevel: result.riskLevel,
        scanFindings: result.findings,
      })
      .where(eq(files.id, file.id));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_SECURITY_SCANNED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
      metadata: { riskLevel: result.riskLevel, findingCount: result.findings.length },
    });

    return {
      fileId: file.id,
      fileName: file.name,
      riskLevel: result.riskLevel,
      findings: result.findings,
    };
  }

  /**
   * Scan every readable unencrypted file across the user's workspace.
   */
  async scanAllFiles(user: AppUser) {
    const readableIds = await aclService.listReadableFileIds(user);
    const reports = [];
    for (const id of readableIds) {
      try {
        reports.push(await this.scanFile(user, id));
      } catch {
        // Skip inaccessible or missing rows safely
      }
    }
    const flaggedCount = reports.filter((r) => r.riskLevel !== 'CLEAN').length;
    return {
      scannedCount: reports.length,
      flaggedCount,
      reports,
    };
  }

  /**
   * Create a new redacted file version replacing every detected secret/PII token,
   * preserving history so users can inspect exact redaction via Version Diffs.
   */
  async redactFile(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'WRITE');
    if (file.isEncrypted) {
      throw new ValidationError('Encrypted files cannot be redacted on the server');
    }

    const [currentVer] = await db
      .select()
      .from(fileVersions)
      .where(eq(fileVersions.id, file.currentVersionId ?? -1))
      .limit(1);

    const original = currentVer?.textContent ?? file.textExcerpt ?? '';
    const { redactedText, replacementsCount } = redactSensitiveContent(original);

    if (replacementsCount === 0) {
      return { file, replacementsCount: 0, versionNumber: currentVer?.versionNumber ?? 1 };
    }

    const buf = Buffer.from(redactedText, 'utf8');
    const sha256 = computeSha256(buf);
    const simhash = computeSimHash(redactedText);
    const storage = getStorageProvider();

    const [existingBlob] = await db
      .select()
      .from(blobs)
      .where(eq(blobs.sha256, sha256))
      .limit(1);

    let blobId: number;
    if (existingBlob) {
      blobId = existingBlob.id;
      await db
        .update(blobs)
        .set({ refCount: sql`${blobs.refCount} + 1` })
        .where(eq(blobs.id, existingBlob.id));
    } else {
      const storageKey = `blobs/${sha256.slice(0, 2)}/${sha256}`;
      await storage.putObject(storageKey, buf, file.mimeType);
      const [insertedBlob] = await db
        .insert(blobs)
        .values({
          sha256,
          storageKey,
          sizeBytes: buf.length,
          mimeType: file.mimeType,
          refCount: 1,
          simhash,
        })
        .returning();
      blobId = insertedBlob.id;
    }

    const [{ maxVer }] = await db
      .select({
        maxVer: sql<number>`COALESCE(MAX(${fileVersions.versionNumber}), 0)::int`,
      })
      .from(fileVersions)
      .where(eq(fileVersions.fileId, file.id));
    const versionNumber = maxVer + 1;

    const [newVer] = await db
      .insert(fileVersions)
      .values({
        fileId: file.id,
        versionNumber,
        blobId,
        sizeBytes: buf.length,
        sha256,
        uploadedById: user.id,
        textContent: redactedText,
        note: `Auto-redacted ${replacementsCount} sensitive item(s)`,
      })
      .returning();

    const rescan = scanSensitiveContent(redactedText);
    const [updated] = await db
      .update(files)
      .set({
        currentVersionId: newVer.id,
        sizeBytes: buf.length,
        sha256,
        simhash,
        textExcerpt: redactedText.slice(0, 4000),
        riskLevel: rescan.riskLevel,
        scanFindings: rescan.findings,
        updatedAt: new Date(),
      })
      .where(eq(files.id, file.id))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_AUTO_REDACTED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'EXECUTED',
      metadata: { replacementsCount, versionNumber, remainingRisk: rescan.riskLevel },
    });

    return { file: updated, replacementsCount, versionNumber, riskLevel: rescan.riskLevel };
  }

  /**
   * Re-read the physical object bytes from object storage and verify SHA-256
   * bit-for-bit against PostgreSQL file and blob records.
   */
  async verifyFileIntegrity(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'READ');
    const [row] = await db
      .select({ blob: blobs, version: fileVersions })
      .from(fileVersions)
      .innerJoin(blobs, eq(fileVersions.blobId, blobs.id))
      .where(eq(fileVersions.id, file.currentVersionId ?? -1))
      .limit(1);

    if (!row) throw new NotFoundError('Current file version not found');

    const storage = getStorageProvider();
    const physicalData = await storage.getObject(row.blob.storageKey);
    const recomputedSha = computeSha256(physicalData);
    const matchesFileRecord = recomputedSha === file.sha256;
    const matchesBlobRecord = recomputedSha === row.blob.sha256;
    const verified = matchesFileRecord && matchesBlobRecord;

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'FILE_INTEGRITY_VERIFIED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: verified ? 'ALLOWED' : 'FAILED',
      metadata: {
        driver: storage.driver,
        recomputedSha,
        expectedSha: file.sha256,
        byteLength: physicalData.length,
      },
    });

    return {
      fileId: file.id,
      fileName: file.name,
      verified,
      storageDriver: storage.driver,
      storageKey: row.blob.storageKey,
      expectedSha256: file.sha256,
      recomputedSha256: recomputedSha,
      byteLength: physicalData.length,
      checkedAt: new Date().toISOString(),
    };
  }
}

export const driveService = new DriveService();
