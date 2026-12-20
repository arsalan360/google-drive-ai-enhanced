import { and, eq, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  files,
  folders,
  resourceShares,
  type ResourceType,
  type SharePermission,
} from '../../db/schema.ts';
import { ForbiddenError, NotFoundError } from '../domain/errors.ts';
import type { AppUser } from '../middleware/auth.ts';
import { auditService } from './auditService.ts';

export type EffectiveAccess = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER' | 'NONE';

/**
 * Pure ACL permission evaluator (exported for unit tests).
 */
export function evaluateEffectiveAccess(input: {
  actorRole: AppUser['role'];
  actorId: number;
  ownerId: number;
  directShare?: SharePermission | null;
  inheritedFolderShare?: SharePermission | null;
}): EffectiveAccess {
  if (input.actorId === input.ownerId) return 'OWNER';
  if (input.actorRole === 'ADMIN') return 'ADMIN';

  const bestShare =
    input.directShare === 'EDITOR' || input.inheritedFolderShare === 'EDITOR'
      ? 'EDITOR'
      : input.directShare === 'VIEWER' || input.inheritedFolderShare === 'VIEWER'
        ? 'VIEWER'
        : null;

  if (!bestShare) return 'NONE';
  if (input.actorRole === 'VIEWER' && bestShare === 'EDITOR') return 'VIEWER';
  return bestShare;
}

export function canRead(access: EffectiveAccess): boolean {
  return access !== 'NONE';
}

export function canWrite(access: EffectiveAccess): boolean {
  return access === 'OWNER' || access === 'ADMIN' || access === 'EDITOR';
}

export function canManageShares(access: EffectiveAccess): boolean {
  return access === 'OWNER' || access === 'ADMIN';
}

class AclService {
  private async findShare(
    resourceType: ResourceType,
    resourceId: number,
    user: AppUser,
  ): Promise<SharePermission | null> {
    const rows = await db
      .select({ permission: resourceShares.permission })
      .from(resourceShares)
      .where(
        and(
          eq(resourceShares.resourceType, resourceType),
          eq(resourceShares.resourceId, resourceId),
          or(
            eq(resourceShares.sharedWithUserId, user.id),
            eq(resourceShares.sharedWithEmail, user.email.toLowerCase()),
          ),
        ),
      )
      .limit(1);
    return rows[0]?.permission ?? null;
  }

  private async findInheritedFolderShare(
    folderId: number | null,
    user: AppUser,
  ): Promise<SharePermission | null> {
    let currentId = folderId;
    const visited = new Set<number>();
    let best: SharePermission | null = null;

    while (currentId !== null && !visited.has(currentId)) {
      visited.add(currentId);
      const share = await this.findShare('FOLDER', currentId, user);
      if (share === 'EDITOR') return 'EDITOR';
      if (share === 'VIEWER') best = 'VIEWER';

      const [parent] = await db
        .select({ parentId: folders.parentId })
        .from(folders)
        .where(eq(folders.id, currentId))
        .limit(1);
      currentId = parent?.parentId ?? null;
    }

    return best;
  }

  async getFileAccess(fileId: number, user: AppUser) {
    const [file] = await db.select().from(files).where(eq(files.id, fileId)).limit(1);
    if (!file) {
      throw new NotFoundError('File not found');
    }

    const directShare = await this.findShare('FILE', file.id, user);
    const inheritedFolderShare = await this.findInheritedFolderShare(file.folderId, user);
    const access = evaluateEffectiveAccess({
      actorRole: user.role,
      actorId: user.id,
      ownerId: file.ownerId,
      directShare,
      inheritedFolderShare,
    });

    return { file, access };
  }

  async requireFileAccess(
    fileId: number,
    user: AppUser,
    level: 'READ' | 'WRITE' | 'MANAGE',
  ) {
    const { file, access } = await this.getFileAccess(fileId, user);
    const allowed =
      level === 'READ'
        ? canRead(access)
        : level === 'WRITE'
          ? canWrite(access)
          : canManageShares(access);

    if (!allowed) {
      await auditService.record({
        actorUserId: user.id,
        actorEmail: user.email,
        action: `FILE_${level}_DENIED`,
        resourceType: 'FILE',
        resourceId: file.id,
        resourceName: file.name,
        outcome: 'DENIED',
        metadata: { access, required: level },
      });
      throw new ForbiddenError('You do not have permission to access this file');
    }

    return { file, access };
  }

  async getFolderAccess(folderId: number, user: AppUser) {
    const [folder] = await db.select().from(folders).where(eq(folders.id, folderId)).limit(1);
    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    const directShare = await this.findShare('FOLDER', folder.id, user);
    const inheritedFolderShare = await this.findInheritedFolderShare(folder.parentId, user);
    const access = evaluateEffectiveAccess({
      actorRole: user.role,
      actorId: user.id,
      ownerId: folder.ownerId,
      directShare,
      inheritedFolderShare,
    });

    return { folder, access };
  }

  async requireFolderAccess(
    folderId: number,
    user: AppUser,
    level: 'READ' | 'WRITE' | 'MANAGE',
  ) {
    const { folder, access } = await this.getFolderAccess(folderId, user);
    const allowed =
      level === 'READ'
        ? canRead(access)
        : level === 'WRITE'
          ? canWrite(access)
          : canManageShares(access);

    if (!allowed) {
      await auditService.record({
        actorUserId: user.id,
        actorEmail: user.email,
        action: `FOLDER_${level}_DENIED`,
        resourceType: 'FOLDER',
        resourceId: folder.id,
        resourceName: folder.name,
        outcome: 'DENIED',
        metadata: { access, required: level },
      });
      throw new ForbiddenError('You do not have permission to access this folder');
    }

    return { folder, access };
  }

  async listReadableFileIds(user: AppUser): Promise<number[]> {
    const allFiles = await db
      .select({ id: files.id, ownerId: files.ownerId, folderId: files.folderId })
      .from(files)
      .where(eq(files.isTrashed, false));

    if (user.role === 'ADMIN') {
      return allFiles.map((f) => f.id);
    }

    const userShares = await db
      .select({
        resourceType: resourceShares.resourceType,
        resourceId: resourceShares.resourceId,
      })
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

    const folderRows = await db
      .select({ id: folders.id, parentId: folders.parentId })
      .from(folders);
    const parentMap = new Map<number, number | null>(
      folderRows.map((f) => [f.id, f.parentId]),
    );

    const isFolderInheritedShared = (folderId: number | null): boolean => {
      let current = folderId;
      const seen = new Set<number>();
      while (current !== null && !seen.has(current)) {
        seen.add(current);
        if (sharedFolderIds.has(current)) return true;
        current = parentMap.get(current) ?? null;
      }
      return false;
    };

    return allFiles
      .filter(
        (f) =>
          f.ownerId === user.id ||
          sharedFileIds.has(f.id) ||
          isFolderInheritedShared(f.folderId),
      )
      .map((f) => f.id);
  }
}

export const aclService = new AclService();
