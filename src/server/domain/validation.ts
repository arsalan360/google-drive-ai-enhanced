import { z } from 'zod';

export const idParamSchema = z.coerce.number().int().positive();

export const encryptionMetaSchema = z.object({
  alg: z.literal('AES-GCM'),
  iv: z.string().min(12).max(64),
  salt: z.string().min(16).max(64),
  iterations: z.number().int().min(50000).max(1000000),
  originalMimeType: z.string().min(1).max(160),
  originalSize: z.number().int().nonnegative(),
});

export const createFolderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required').max(120),
  parentId: z.number().int().positive().nullable().optional(),
});

export const updateFolderSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  isStarred: z.boolean().optional(),
});

export const updateFileSchema = z.object({
  name: z.string().trim().min(1).max(180).optional(),
  folderId: z.number().int().positive().nullable().optional(),
  isStarred: z.boolean().optional(),
});

export const initUploadSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  fileName: z.string().trim().min(1).max(180),
  folderId: z.number().int().positive().nullable().optional(),
  targetFileId: z.number().int().positive().nullable().optional(),
  mimeType: z.string().trim().min(1).max(160).default('application/octet-stream'),
  totalSize: z.number().int().nonnegative().max(100 * 1024 * 1024), // 100 MB cap
  chunkSize: z.number().int().min(1024).max(8 * 1024 * 1024).default(512 * 1024),
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/i, 'Invalid SHA-256 hex digest').nullable().optional(),
  isEncrypted: z.boolean().default(false),
  encryptionMeta: encryptionMetaSchema.nullable().optional(),
  note: z.string().trim().max(300).optional(),
});

export const completeUploadSchema = z.object({
  note: z.string().trim().max(300).optional(),
  forceUpload: z.boolean().optional(),
});

export const checkDuplicateSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  sampleText: z.string().max(50000).optional(),
  fileName: z.string().max(180).optional(),
});

export const createShareSchema = z.object({
  resourceType: z.enum(['FILE', 'FOLDER']),
  resourceId: z.number().int().positive(),
  email: z.string().trim().email().transform((e) => e.toLowerCase()),
  permission: z.enum(['VIEWER', 'EDITOR']),
});

export const createShareLinkSchema = z.object({
  resourceType: z.enum(['FILE', 'FOLDER']),
  resourceId: z.number().int().positive(),
  label: z.string().trim().max(120).optional(),
  expiresInHours: z.number().min(0.25).max(24 * 365).default(24),
  maxViews: z.number().int().min(1).max(1000).default(10),
  allowDownload: z.boolean().default(true),
});

export const copilotQuerySchema = z.object({
  prompt: z.string().trim().min(2).max(2000),
  folderId: z.number().int().positive().nullable().optional(),
});

export const copilotConfirmSchema = z.object({
  proposalId: z.string().uuid(),
});

export const diffQuerySchema = z.object({
  fromVersion: z.coerce.number().int().positive(),
  toVersion: z.coerce.number().int().positive(),
});

export const listQuerySchema = z.object({
  section: z.enum(['my-drive', 'shared', 'starred', 'recent', 'trash']).default('my-drive'),
  folderId: z.coerce.number().int().positive().optional(),
  search: z.string().max(200).optional(),
  sortBy: z.enum(['name', 'updatedAt', 'sizeBytes']).default('updatedAt'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
});

export const updateRoleSchema = z.object({
  role: z.enum(['ADMIN', 'EDITOR', 'VIEWER']),
});

export const applyOrganizeSchema = z.object({
  moves: z
    .array(
      z.object({
        fileId: z.number().int().positive(),
        suggestedFolderName: z.string().trim().min(1).max(120),
      }),
    )
    .min(1)
    .max(200),
});

export const radarConfirmSchema = z.object({
  scanId: z.string().uuid(),
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(2).max(180),
        description: z.string().trim().max(600).default(''),
        category: z.enum(['TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT']).default('TASK'),
        priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
        dueDate: z.string().nullable().optional(),
        dueDateLabel: z.string().trim().max(100).nullable().optional(),
        dateConfidence: z.enum(['EXACT', 'RELATIVE', 'MISSING']).default('MISSING'),
        origin: z.enum(['DOCUMENT_FACT', 'AI_SUGGESTION']).default('DOCUMENT_FACT'),
        sourcePageNumber: z.number().int().min(1).max(5000).nullable().optional(),
        sourceQuote: z.string().trim().max(400).nullable().optional(),
      }),
    )
    .max(100),
});

export const radarUpdateTaskSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  description: z.string().trim().max(600).optional(),
  category: z.enum(['TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT']).optional(),
  status: z.enum(['PENDING', 'COMPLETED']).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  dueDate: z.string().nullable().optional(),
  dueDateLabel: z.string().trim().max(100).nullable().optional(),
});

export const radarListQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'COMPLETED']).default('ALL'),
  category: z
    .enum(['ALL', 'TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT'])
    .default('ALL'),
  origin: z.enum(['ALL', 'DOCUMENT_FACT', 'AI_SUGGESTION']).default('ALL'),
  fileId: z.coerce.number().int().positive().optional(),
  search: z.string().max(160).optional(),
});

export const radarCalendarSyncSchema = z.object({
  eventId: z.string().trim().min(1).max(256),
  htmlLink: z
    .string()
    .trim()
    .url()
    .max(600)
    .refine((u) => u.startsWith('https://www.google.com/calendar/') || u.startsWith('https://calendar.google.com/'), {
      message: 'Calendar link must be a valid Google Calendar URL.',
    })
    .nullable()
    .optional(),
});
