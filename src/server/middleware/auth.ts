import type { Request, Response, NextFunction } from 'express';
import { eq, sql } from 'drizzle-orm';
import { adminAuth } from '../../lib/firebase-admin.ts';
import { db } from '../../db/index.ts';
import { resourceShares, users, type UserRole } from '../../db/schema.ts';

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  avatarUrl: string | null;
}

export interface AuthRequest extends Request {
  appUser?: AppUser;
}

const DEFAULT_INITIAL_ADMIN = 'arsalanusmani1501@gmail.com';

async function syncUserFromToken(decoded: {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}): Promise<AppUser> {
  const email = (decoded.email ?? `${decoded.uid}@unknown.local`).toLowerCase();
  const displayName = decoded.name?.trim() || email.split('@')[0];
  const avatarUrl = decoded.picture ?? null;

  const configuredAdminEmail = (process.env['INITIAL_ADMIN_EMAIL'] || DEFAULT_INITIAL_ADMIN)
    .trim()
    .toLowerCase();

  try {
    const existing = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);

    let role: UserRole = existing[0]?.role ?? 'EDITOR';
    if (!existing[0]) {
      const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
      if (email === configuredAdminEmail || count === 0) {
        role = 'ADMIN';
      }
    }

    const [saved] = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email,
        name: displayName,
        role,
        avatarUrl,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          name: displayName,
          avatarUrl,
          updatedAt: new Date(),
        },
      })
      .returning();

    // Backfill pending email-based shares to this newly synced userId
    await db
      .update(resourceShares)
      .set({ sharedWithUserId: saved.id })
      .where(eq(resourceShares.sharedWithEmail, email));

    return {
      id: saved.id,
      uid: saved.uid,
      email: saved.email,
      name: saved.name,
      role: saved.role,
      avatarUrl: saved.avatarUrl,
    };
  } catch (error) {
    console.error('Database user sync failed:', error);
    throw new Error('Authentication profile sync failed.', { cause: error });
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty bearer token' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.appUser = await syncUserFromToken(decoded);
    next();
  } catch (error) {
    console.error('Firebase ID token verification failed:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.appUser) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (req.appUser.role !== 'ADMIN') {
    res.status(403).json({ error: 'Forbidden: Administrator role required' });
    return;
  }
  next();
};
