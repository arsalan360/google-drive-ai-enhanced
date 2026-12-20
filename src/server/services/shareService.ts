import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  blobs,
  files,
  fileVersions,
  resourceShares,
  shareLinks,
  users,
  type ResourceType,
  type SharePermission,
} from '../../db/schema.ts';
import { GoneError, NotFoundError } from '../domain/errors.ts';
import { computeSha256, generateShareToken } from '../domain/similarity.ts';
import type { AppUser } from '../middleware/auth.ts';
import { getStorageProvider } from '../storage/storageProvider.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';

export class ShareService {
  async listResourceShares(user: AppUser, resourceType: ResourceType, resourceId: number) {
    if (resourceType === 'FILE') {
      await aclService.requireFileAccess(resourceId, user, 'READ');
    } else {
      await aclService.requireFolderAccess(resourceId, user, 'READ');
    }

    return db
      .select()
      .from(resourceShares)
      .where(
        and(
          eq(resourceShares.resourceType, resourceType),
          eq(resourceShares.resourceId, resourceId),
        ),
      )
      .orderBy(desc(resourceShares.createdAt));
  }

  async grantShare(
    user: AppUser,
    input: {
      resourceType: ResourceType;
      resourceId: number;
      email: string;
      permission: SharePermission;
    },
  ) {
    const resourceName =
      input.resourceType === 'FILE'
        ? (await aclService.requireFileAccess(input.resourceId, user, 'MANAGE')).file.name
        : (await aclService.requireFolderAccess(input.resourceId, user, 'MANAGE')).folder.name;

    const lowerEmail = input.email.toLowerCase();
    const [targetUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, lowerEmail))
      .limit(1);

    const [saved] = await db
      .insert(resourceShares)
      .values({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        sharedWithEmail: lowerEmail,
        sharedWithUserId: targetUser?.id ?? null,
        permission: input.permission,
        grantedById: user.id,
      })
      .onConflictDoUpdate({
        target: [
          resourceShares.resourceType,
          resourceShares.resourceId,
          resourceShares.sharedWithEmail,
        ],
        set: {
          permission: input.permission,
          sharedWithUserId: targetUser?.id ?? null,
        },
      })
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SHARE_GRANTED',
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      resourceName,
      outcome: 'ALLOWED',
      metadata: { sharedWithEmail: lowerEmail, permission: input.permission },
    });

    return saved;
  }

  async revokeShare(user: AppUser, shareId: number) {
    const [existing] = await db
      .select()
      .from(resourceShares)
      .where(eq(resourceShares.id, shareId))
      .limit(1);
    if (!existing) throw new NotFoundError('Share record not found');

    if (existing.resourceType === 'FILE') {
      await aclService.requireFileAccess(existing.resourceId, user, 'MANAGE');
    } else {
      await aclService.requireFolderAccess(existing.resourceId, user, 'MANAGE');
    }

    await db.delete(resourceShares).where(eq(resourceShares.id, shareId));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SHARE_REVOKED',
      resourceType: existing.resourceType,
      resourceId: existing.resourceId,
      outcome: 'ALLOWED',
      metadata: { revokedEmail: existing.sharedWithEmail },
    });
  }

  async createShareLink(
    user: AppUser,
    input: {
      resourceType: ResourceType;
      resourceId: number;
      label?: string;
      expiresInHours: number;
      maxViews: number;
      allowDownload: boolean;
    },
    baseUrl: string,
  ) {
    const resourceName =
      input.resourceType === 'FILE'
        ? (await aclService.requireFileAccess(input.resourceId, user, 'MANAGE')).file.name
        : (await aclService.requireFolderAccess(input.resourceId, user, 'MANAGE')).folder.name;

    const { token, tokenHash } = generateShareToken();
    const expiresAt = new Date(Date.now() + input.expiresInHours * 3600 * 1000);

    const [created] = await db
      .insert(shareLinks)
      .values({
        tokenHash,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        createdById: user.id,
        label: input.label ?? null,
        expiresAt,
        maxViews: input.maxViews,
        allowDownload: input.allowDownload,
      })
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SHARE_LINK_CREATED',
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      resourceName,
      outcome: 'ALLOWED',
      metadata: {
        linkId: created.id,
        expiresAt: expiresAt.toISOString(),
        maxViews: input.maxViews,
      },
    });

    const cleanBase = baseUrl.replace(/\/+$/, '');
    return {
      link: {
        id: created.id,
        label: created.label,
        expiresAt: created.expiresAt,
        maxViews: created.maxViews,
        viewCount: created.viewCount,
        allowDownload: created.allowDownload,
        isRevoked: created.isRevoked,
        createdAt: created.createdAt,
      },
      // Token is returned ONCE on creation; only SHA-256 hash is persisted in PostgreSQL
      shareUrl: `${cleanBase}/?share=${encodeURIComponent(token)}`,
      token,
    };
  }

  async listShareLinks(user: AppUser, resourceType: ResourceType, resourceId: number) {
    if (resourceType === 'FILE') {
      await aclService.requireFileAccess(resourceId, user, 'MANAGE');
    } else {
      await aclService.requireFolderAccess(resourceId, user, 'MANAGE');
    }

    return db
      .select({
        id: shareLinks.id,
        label: shareLinks.label,
        expiresAt: shareLinks.expiresAt,
        maxViews: shareLinks.maxViews,
        viewCount: shareLinks.viewCount,
        allowDownload: shareLinks.allowDownload,
        isRevoked: shareLinks.isRevoked,
        createdAt: shareLinks.createdAt,
        lastViewedAt: shareLinks.lastViewedAt,
      })
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.resourceType, resourceType),
          eq(shareLinks.resourceId, resourceId),
        ),
      )
      .orderBy(desc(shareLinks.createdAt));
  }

  async revokeShareLink(user: AppUser, linkId: number) {
    const [existing] = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, linkId))
      .limit(1);
    if (!existing) throw new NotFoundError('Share link not found');

    if (existing.resourceType === 'FILE') {
      await aclService.requireFileAccess(existing.resourceId, user, 'MANAGE');
    } else {
      await aclService.requireFolderAccess(existing.resourceId, user, 'MANAGE');
    }

    await db
      .update(shareLinks)
      .set({ isRevoked: true })
      .where(eq(shareLinks.id, linkId));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SHARE_LINK_REVOKED',
      resourceType: existing.resourceType,
      resourceId: existing.resourceId,
      outcome: 'ALLOWED',
      metadata: { linkId },
    });
  }

  /**
   * Atomically validate expiration, revocation, and view cap on a capability link.
   * Uses a single conditional UPDATE ... RETURNING so concurrent requests cannot exceed maxViews.
   */
  async consumeShareLink(rawToken: string) {
    const tokenHash = computeSha256(rawToken);
    const now = new Date();

    const [updated] = await db
      .update(shareLinks)
      .set({
        viewCount: sql`${shareLinks.viewCount} + 1`,
        lastViewedAt: now,
      })
      .where(
        and(
          eq(shareLinks.tokenHash, tokenHash),
          eq(shareLinks.isRevoked, false),
          gt(shareLinks.expiresAt, now),
          lt(shareLinks.viewCount, shareLinks.maxViews),
        ),
      )
      .returning();

    if (!updated) {
      const [probe] = await db
        .select({
          isRevoked: shareLinks.isRevoked,
          expiresAt: shareLinks.expiresAt,
          viewCount: shareLinks.viewCount,
          maxViews: shareLinks.maxViews,
        })
        .from(shareLinks)
        .where(eq(shareLinks.tokenHash, tokenHash))
        .limit(1);

      if (!probe) throw new NotFoundError('Share link does not exist');
      if (probe.isRevoked) throw new GoneError('This share link has been revoked');
      if (probe.expiresAt <= now) throw new GoneError('This share link has expired');
      if (probe.viewCount >= probe.maxViews) {
        throw new GoneError('This share link has reached its maximum view limit');
      }
      throw new GoneError('Share link is no longer active');
    }

    if (updated.resourceType !== 'FILE') {
      throw new NotFoundError('Only file share links support direct preview');
    }

    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, updated.resourceId), eq(files.isTrashed, false)))
      .limit(1);
    if (!file) throw new NotFoundError('Shared file is no longer available');

    await auditService.record({
      actorEmail: 'public-link-viewer',
      action: 'SHARE_LINK_ACCESSED',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'ALLOWED',
      metadata: {
        linkId: updated.id,
        viewCount: updated.viewCount,
        maxViews: updated.maxViews,
      },
    });

    return {
      link: {
        id: updated.id,
        label: updated.label,
        expiresAt: updated.expiresAt,
        maxViews: updated.maxViews,
        viewCount: updated.viewCount,
        allowDownload: updated.allowDownload,
      },
      file: {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        isEncrypted: file.isEncrypted,
        encryptionMeta: file.encryptionMeta,
        previewText: file.isEncrypted ? null : file.textExcerpt,
        updatedAt: file.updatedAt,
      },
    };
  }

  async downloadViaShareLink(rawToken: string) {
    const tokenHash = computeSha256(rawToken);
    const now = new Date();
    const [link] = await db
      .select()
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.tokenHash, tokenHash),
          eq(shareLinks.isRevoked, false),
          gt(shareLinks.expiresAt, now),
          sql`${shareLinks.viewCount} <= ${shareLinks.maxViews}`,
        ),
      )
      .limit(1);

    if (!link) throw new GoneError('Share link is expired, revoked, or invalid');
    if (!link.allowDownload) throw new GoneError('Downloads are disabled for this link');

    const [file] = await db
      .select()
      .from(files)
      .where(eq(files.id, link.resourceId))
      .limit(1);
    if (!file || !file.currentVersionId) throw new NotFoundError('Shared file not found');

    const [row] = await db
      .select({ blob: blobs })
      .from(fileVersions)
      .innerJoin(blobs, eq(fileVersions.blobId, blobs.id))
      .where(eq(fileVersions.id, file.currentVersionId))
      .limit(1);
    if (!row) throw new NotFoundError('File data not found');

    const data = await getStorageProvider().getObject(row.blob.storageKey);
    return { file, data };
  }
}

export const shareService = new ShareService();
