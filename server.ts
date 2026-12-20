import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { eq } from 'drizzle-orm';
import { ZodError } from 'zod';
import { db } from './src/db/index.ts';
import { users } from './src/db/schema.ts';
import { AppError } from './src/server/domain/errors.ts';
import {
  applyOrganizeSchema,
  checkDuplicateSchema,
  completeUploadSchema,
  copilotConfirmSchema,
  copilotQuerySchema,
  createFolderSchema,
  createShareLinkSchema,
  createShareSchema,
  diffQuerySchema,
  idParamSchema,
  initUploadSchema,
  listQuerySchema,
  radarCalendarSyncSchema,
  radarConfirmSchema,
  radarListQuerySchema,
  radarUpdateTaskSchema,
  updateFileSchema,
  updateFolderSchema,
  updateRoleSchema,
} from './src/server/domain/validation.ts';
import { requireAdmin, requireAuth, type AuthRequest } from './src/server/middleware/auth.ts';
import { actionRadarService } from './src/server/services/actionRadarService.ts';
import { auditService } from './src/server/services/auditService.ts';
import { copilotService } from './src/server/services/copilotService.ts';
import { driveService } from './src/server/services/driveService.ts';
import { graphService } from './src/server/services/graphService.ts';
import { shareService } from './src/server/services/shareService.ts';
import { telemetryService } from './src/server/services/telemetryService.ts';
import { uploadService } from './src/server/services/uploadService.ts';

const PORT = 3000;
const app = express();

app.set('trust proxy', 1);

// Basic baseline security headers (iframe-friendly for AI Studio preview)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Binary raw chunk parser for chunked uploads
app.use(
  '/api/uploads',
  express.raw({ type: 'application/octet-stream', limit: '10mb' }),
);
app.use(express.json({ limit: '2mb' }));

// Helper to wrap async handlers and forward errors to centralized error middleware
const asyncHandler =
  (fn: (req: AuthRequest, res: Response) => Promise<void>) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };

const parsePublicBaseUrl = (req: Request): string => {
  const configured = process.env['APP_URL']?.trim();
  if (configured && configured.startsWith('http')) return configured;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
};

// ---------------- Public health & capability share link routes ----------------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get(
  '/api/public/share/:token',
  asyncHandler(async (req, res) => {
    const token = String(req.params.token ?? '').trim();
    if (!token || token.length < 16) {
      res.status(400).json({ error: 'Invalid share link token' });
      return;
    }
    const result = await shareService.consumeShareLink(token);
    res.json(result);
  }),
);

app.get(
  '/api/public/share/:token/download',
  asyncHandler(async (req, res) => {
    const token = String(req.params.token ?? '').trim();
    const { file, data } = await shareService.downloadViaShareLink(token);
    const safeName = file.name.replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', file.isEncrypted ? 'application/octet-stream' : file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-VaultDrive-Encrypted', file.isEncrypted ? 'true' : 'false');
    res.send(data);
  }),
);

// ---------------- Authenticated user & RBAC routes ----------------
app.get(
  '/api/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    await driveService.seedStarterIfEmpty(req.appUser!);
    res.json({ user: req.appUser });
  }),
);

app.get(
  '/api/admin/users',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        createdAt: users.createdAt,
      })
      .from(users);
    res.json({ users: rows });
  }),
);

app.patch(
  '/api/admin/users/:id/role',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const targetId = idParamSchema.parse(req.params.id);
    const { role } = updateRoleSchema.parse(req.body);
    const [updated] = await db
      .update(users)
      .set({ role, updatedAt: new Date() })
      .where(eq(users.id, targetId))
      .returning({ id: users.id, email: users.email, name: users.name, role: users.role });
    res.json({ user: updated });
  }),
);

// ---------------- Workspace & Folders ----------------
app.get(
  '/api/drive',
  requireAuth,
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const data = await driveService.listWorkspace(req.appUser!, query);
    res.json(data);
  }),
);

app.post(
  '/api/folders',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = createFolderSchema.parse(req.body);
    const folder = await driveService.createFolder(req.appUser!, input);
    res.status(201).json({ folder });
  }),
);

app.patch(
  '/api/folders/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const folderId = idParamSchema.parse(req.params.id);
    const input = updateFolderSchema.parse(req.body);
    const folder = await driveService.updateFolder(req.appUser!, folderId, input);
    res.json({ folder });
  }),
);

app.post(
  '/api/folders/:id/trash',
  requireAuth,
  asyncHandler(async (req, res) => {
    const folderId = idParamSchema.parse(req.params.id);
    const folder = await driveService.trashFolder(req.appUser!, folderId);
    res.json({ folder });
  }),
);

app.post(
  '/api/folders/:id/restore',
  requireAuth,
  asyncHandler(async (req, res) => {
    const folderId = idParamSchema.parse(req.params.id);
    const folder = await driveService.restoreFolder(req.appUser!, folderId);
    res.json({ folder });
  }),
);

app.delete(
  '/api/folders/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const folderId = idParamSchema.parse(req.params.id);
    await driveService.deleteFolderPermanent(req.appUser!, folderId);
    res.json({ deleted: true });
  }),
);

// ---------------- Files, Versions & Diffs ----------------
app.get(
  '/api/files/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const detail = await driveService.getFileDetailAndVersions(req.appUser!, fileId);
    res.json(detail);
  }),
);

app.patch(
  '/api/files/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const input = updateFileSchema.parse(req.body);
    const file = await driveService.updateFile(req.appUser!, fileId, input);
    res.json({ file });
  }),
);

app.post(
  '/api/files/:id/trash',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const file = await driveService.trashFile(req.appUser!, fileId);
    res.json({ file });
  }),
);

app.post(
  '/api/files/:id/restore',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const file = await driveService.restoreFile(req.appUser!, fileId);
    res.json({ file });
  }),
);

app.delete(
  '/api/files/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    await driveService.deleteFilePermanent(req.appUser!, fileId);
    res.json({ deleted: true });
  }),
);

app.get(
  '/api/files/:id/download',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const versionParam = req.query.version ? idParamSchema.parse(req.query.version) : undefined;
    const inline = req.query.inline === '1';
    const { file, data } = await driveService.getFileBytes(req.appUser!, fileId, versionParam);
    const safeName = file.name.replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', file.isEncrypted ? 'application/octet-stream' : file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${inline && !file.isEncrypted ? 'inline' : 'attachment'}; filename="${safeName}"`,
    );
    res.setHeader('X-VaultDrive-Encrypted', file.isEncrypted ? 'true' : 'false');
    res.send(data);
  }),
);

app.post(
  '/api/files/:id/versions/:versionNumber/restore',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const versionNumber = idParamSchema.parse(req.params.versionNumber);
    const result = await driveService.restoreVersion(req.appUser!, fileId, versionNumber);
    res.json(result);
  }),
);

app.get(
  '/api/files/:id/diff',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const { fromVersion, toVersion } = diffQuerySchema.parse(req.query);
    const diff = await driveService.diffVersions(req.appUser!, fileId, fromVersion, toVersion);
    res.json(diff);
  }),
);

// ---------------- Idempotent Chunked Uploads & Dedup ----------------
app.post(
  '/api/uploads/check-duplicate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = checkDuplicateSchema.parse(req.body);
    const result = await uploadService.checkDuplicates(req.appUser!, input);
    res.json(result);
  }),
);

app.post(
  '/api/uploads/init',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = initUploadSchema.parse(req.body);
    const result = await uploadService.initSession(req.appUser!, input);
    res.status(result.reused ? 200 : 201).json(result);
  }),
);

app.put(
  '/api/uploads/:sessionId/chunks/:chunkIndex',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessionId = String(req.params.sessionId);
    const chunkIndex = Number(req.params.chunkIndex);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      res.status(400).json({ error: 'Invalid chunk index' });
      return;
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await uploadService.uploadChunk(req.appUser!, sessionId, chunkIndex, buf);
    res.json(result);
  }),
);

app.post(
  '/api/uploads/:sessionId/complete',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessionId = String(req.params.sessionId);
    const opts = completeUploadSchema.parse(req.body ?? {});
    const result = await uploadService.completeSession(req.appUser!, sessionId, opts);
    res.json(result);
  }),
);

// ---------------- Sharing & Expiring View-Capped Links ----------------
app.get(
  '/api/shares',
  requireAuth,
  asyncHandler(async (req, res) => {
    const resourceType = req.query.resourceType === 'FOLDER' ? 'FOLDER' : 'FILE';
    const resourceId = idParamSchema.parse(req.query.resourceId);
    const shares = await shareService.listResourceShares(req.appUser!, resourceType, resourceId);
    const links = await shareService
      .listShareLinks(req.appUser!, resourceType, resourceId)
      .catch(() => []);
    res.json({ shares, links });
  }),
);

app.post(
  '/api/shares',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = createShareSchema.parse(req.body);
    const share = await shareService.grantShare(req.appUser!, input);
    res.status(201).json({ share });
  }),
);

app.delete(
  '/api/shares/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const shareId = idParamSchema.parse(req.params.id);
    await shareService.revokeShare(req.appUser!, shareId);
    res.json({ deleted: true });
  }),
);

app.post(
  '/api/share-links',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = createShareLinkSchema.parse(req.body);
    const baseUrl = parsePublicBaseUrl(req);
    const result = await shareService.createShareLink(req.appUser!, input, baseUrl);
    res.status(201).json(result);
  }),
);

app.delete(
  '/api/share-links/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const linkId = idParamSchema.parse(req.params.id);
    await shareService.revokeShareLink(req.appUser!, linkId);
    res.json({ revoked: true });
  }),
);

// ---------------- Policy-Gated AI File Copilot ----------------
app.get(
  '/api/copilot/proposals',
  requireAuth,
  asyncHandler(async (req, res) => {
    const proposals = await copilotService.listRecentProposals(req.appUser!);
    res.json({ proposals });
  }),
);

app.post(
  '/api/copilot/query',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { prompt, folderId } = copilotQuerySchema.parse(req.body);
    const result = await copilotService.query(req.appUser!, prompt, folderId);
    res.json(result);
  }),
);

app.post(
  '/api/copilot/confirm',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { proposalId } = copilotConfirmSchema.parse(req.body);
    const result = await copilotService.confirmProposal(req.appUser!, proposalId);
    res.json(result);
  }),
);

app.post(
  '/api/copilot/proposals/:proposalId/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const proposalId = String(req.params.proposalId);
    const result = await copilotService.cancelProposal(req.appUser!, proposalId);
    res.json(result);
  }),
);

// ---------------- Telemetry & Audit Logs ----------------
app.get(
  '/api/telemetry',
  requireAuth,
  asyncHandler(async (req, res) => {
    const telemetry = await telemetryService.getTelemetry(req.appUser!);
    res.json(telemetry);
  }),
);

app.get(
  '/api/audit-logs',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const logs = await telemetryService.getAuditLogs(req.appUser!, limit);
    res.json({ logs });
  }),
);

app.get(
  '/api/audit-logs/verify',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const result = await auditService.verifyChain();
    res.json(result);
  }),
);

// ---------------- Secret / PII Scanner & Storage Integrity ----------------
app.post(
  '/api/files/:id/scan',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const report = await driveService.scanFile(req.appUser!, fileId);
    res.json(report);
  }),
);

app.post(
  '/api/security/scan-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    const summary = await driveService.scanAllFiles(req.appUser!);
    res.json(summary);
  }),
);

app.post(
  '/api/files/:id/redact',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const result = await driveService.redactFile(req.appUser!, fileId);
    res.json(result);
  }),
);

app.post(
  '/api/files/:id/verify-integrity',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.id);
    const result = await driveService.verifyFileIntegrity(req.appUser!, fileId);
    res.json(result);
  }),
);

// ---------------- Knowledge Graph & Smart Auto-Organize ----------------
app.get(
  '/api/graph',
  requireAuth,
  asyncHandler(async (req, res) => {
    const graph = await graphService.buildKnowledgeGraph(req.appUser!);
    res.json(graph);
  }),
);

app.post(
  '/api/organize/plan',
  requireAuth,
  asyncHandler(async (req, res) => {
    const plan = await graphService.planOrganization(req.appUser!);
    res.json(plan);
  }),
);

app.post(
  '/api/organize/apply',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { moves } = applyOrganizeSchema.parse(req.body);
    const result = await graphService.applyOrganization(req.appUser!, moves);
    res.json(result);
  }),
);

// ---------------- AI Action Radar ----------------
app.get(
  '/api/radar/overview',
  requireAuth,
  asyncHandler(async (req, res) => {
    const overview = await actionRadarService.getOverview(req.appUser!);
    res.json(overview);
  }),
);

app.get(
  '/api/radar/tasks',
  requireAuth,
  asyncHandler(async (req, res) => {
    const filters = radarListQuerySchema.parse(req.query);
    const tasks = await actionRadarService.listTasks(req.appUser!, filters);
    res.json({ tasks });
  }),
);

app.post(
  '/api/radar/scan/:fileId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const fileId = idParamSchema.parse(req.params.fileId);
    const result = await actionRadarService.previewScan(req.appUser!, fileId);
    res.status(201).json(result);
  }),
);

app.post(
  '/api/radar/confirm',
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = radarConfirmSchema.parse(req.body);
    const result = await actionRadarService.confirmScanTasks(req.appUser!, input);
    res.status(201).json(result);
  }),
);

app.patch(
  '/api/radar/tasks/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const taskId = idParamSchema.parse(req.params.id);
    const input = radarUpdateTaskSchema.parse(req.body);
    const task = await actionRadarService.updateTask(req.appUser!, taskId, input);
    res.json({ task });
  }),
);

app.post(
  '/api/radar/tasks/:id/calendar-sync',
  requireAuth,
  asyncHandler(async (req, res) => {
    const taskId = idParamSchema.parse(req.params.id);
    const input = radarCalendarSyncSchema.parse(req.body);
    const task = await actionRadarService.recordCalendarSync(req.appUser!, taskId, input);
    res.json({ task });
  }),
);

app.delete(
  '/api/radar/tasks/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const taskId = idParamSchema.parse(req.params.id);
    const result = await actionRadarService.deleteTask(req.appUser!, taskId);
    res.json(result);
  }),
);

// Centralized API Error Handler
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || 'Validation failed',
      issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error('Unhandled API error:', err);
  const message = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({ error: message });
});

async function start() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VaultDrive server running on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start VaultDrive server:', err);
  process.exit(1);
});
