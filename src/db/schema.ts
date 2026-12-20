import {
  pgTable,
  serial,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

export type UserRole = 'ADMIN' | 'EDITOR' | 'VIEWER';
export type ResourceType = 'FILE' | 'FOLDER';
export type SharePermission = 'VIEWER' | 'EDITOR';
export type AuditOutcome = 'ALLOWED' | 'DENIED' | 'DRY_RUN' | 'EXECUTED' | 'FAILED';
export type CopilotActionType =
  | 'RENAME_FILE'
  | 'MOVE_FILE'
  | 'CREATE_FOLDER'
  | 'STAR_FILE'
  | 'TRASH_FILE'
  | 'NONE';

export interface EncryptionMetadata {
  alg: 'AES-GCM';
  iv: string;
  salt: string;
  iterations: number;
  originalMimeType: string;
  originalSize: number;
}

export type RiskLevel = 'CLEAN' | 'LOW' | 'HIGH' | 'CRITICAL';

export interface ScanFinding {
  kind: 'API_KEY' | 'PRIVATE_KEY' | 'JWT' | 'CREDIT_CARD' | 'SSN' | 'EMAIL' | 'HIGH_ENTROPY';
  severity: 'LOW' | 'HIGH' | 'CRITICAL';
  label: string;
  preview: string;
  line: number;
  count: number;
}

export interface CopilotCitation {
  fileId: number;
  fileName: string;
  versionNumber: number;
  snippet: string;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').$type<UserRole>().notNull().default('EDITOR'),
  avatarUrl: text('avatar_url'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const blobs = pgTable('blobs', {
  id: serial('id').primaryKey(),
  sha256: text('sha256').notNull().unique(),
  storageKey: text('storage_key').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  mimeType: text('mime_type').notNull(),
  refCount: integer('ref_count').notNull().default(1),
  simhash: text('simhash'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const folders = pgTable(
  'folders',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    parentId: integer('parent_id'),
    ownerId: integer('owner_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    isStarred: boolean('is_starred').notNull().default(false),
    isTrashed: boolean('is_trashed').notNull().default(false),
    trashedAt: timestamp('trashed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('folders_owner_parent_idx').on(table.ownerId, table.parentId),
    index('folders_trashed_idx').on(table.isTrashed),
  ],
);

export const files = pgTable(
  'files',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    folderId: integer('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    ownerId: integer('owner_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    currentVersionId: integer('current_version_id'),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    simhash: text('simhash'),
    isEncrypted: boolean('is_encrypted').notNull().default(false),
    encryptionMeta: jsonb('encryption_meta').$type<EncryptionMetadata | null>(),
    textExcerpt: text('text_excerpt'),
    riskLevel: text('risk_level').$type<RiskLevel>().notNull().default('CLEAN'),
    scanFindings: jsonb('scan_findings').$type<ScanFinding[]>().notNull().default([]),
    isStarred: boolean('is_starred').notNull().default(false),
    isTrashed: boolean('is_trashed').notNull().default(false),
    trashedAt: timestamp('trashed_at'),
    lastAccessedAt: timestamp('last_accessed_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('files_owner_folder_idx').on(table.ownerId, table.folderId),
    index('files_sha256_idx').on(table.sha256),
    index('files_trashed_idx').on(table.isTrashed),
  ],
);

export const fileVersions = pgTable(
  'file_versions',
  {
    id: serial('id').primaryKey(),
    fileId: integer('file_id')
      .references(() => files.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    blobId: integer('blob_id')
      .references(() => blobs.id, { onDelete: 'restrict' })
      .notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    uploadedById: integer('uploaded_by_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    textContent: text('text_content'),
    note: text('note'),
    isEncrypted: boolean('is_encrypted').notNull().default(false),
    encryptionMeta: jsonb('encryption_meta').$type<EncryptionMetadata | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('file_versions_file_num_idx').on(table.fileId, table.versionNumber),
  ],
);

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    fileName: text('file_name').notNull(),
    folderId: integer('folder_id'),
    targetFileId: integer('target_file_id'),
    mimeType: text('mime_type').notNull(),
    totalSize: bigint('total_size', { mode: 'number' }).notNull(),
    chunkSize: integer('chunk_size').notNull(),
    totalChunks: integer('total_chunks').notNull(),
    expectedSha256: text('expected_sha256'),
    receivedChunks: jsonb('received_chunks').$type<number[]>().notNull().default([]),
    isEncrypted: boolean('is_encrypted').notNull().default(false),
    encryptionMeta: jsonb('encryption_meta').$type<EncryptionMetadata | null>(),
    status: text('status')
      .$type<'PENDING' | 'COMPLETED' | 'ABORTED'>()
      .notNull()
      .default('PENDING'),
    resultingFileId: integer('resulting_file_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
  },
  (table) => [
    uniqueIndex('upload_sessions_user_idem_idx').on(table.userId, table.idempotencyKey),
  ],
);

export const resourceShares = pgTable(
  'resource_shares',
  {
    id: serial('id').primaryKey(),
    resourceType: text('resource_type').$type<ResourceType>().notNull(),
    resourceId: integer('resource_id').notNull(),
    sharedWithEmail: text('shared_with_email').notNull(),
    sharedWithUserId: integer('shared_with_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    permission: text('permission').$type<SharePermission>().notNull().default('VIEWER'),
    grantedById: integer('granted_by_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('resource_shares_unique_idx').on(
      table.resourceType,
      table.resourceId,
      table.sharedWithEmail,
    ),
    index('resource_shares_email_idx').on(table.sharedWithEmail),
  ],
);

export const shareLinks = pgTable(
  'share_links',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    resourceType: text('resource_type').$type<ResourceType>().notNull(),
    resourceId: integer('resource_id').notNull(),
    createdById: integer('created_by_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    label: text('label'),
    expiresAt: timestamp('expires_at').notNull(),
    maxViews: integer('max_views').notNull(),
    viewCount: integer('view_count').notNull().default(0),
    allowDownload: boolean('allow_download').notNull().default(true),
    isRevoked: boolean('is_revoked').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    lastViewedAt: timestamp('last_viewed_at'),
  },
  (table) => [index('share_links_resource_idx').on(table.resourceType, table.resourceId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: integer('resource_id'),
    resourceName: text('resource_name'),
    outcome: text('outcome').$type<AuditOutcome>().notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
    prevHash: text('prev_hash'),
    entryHash: text('entry_hash'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUserId),
    index('audit_logs_created_idx').on(table.createdAt),
  ],
);

export const aiProposals = pgTable(
  'ai_proposals',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    prompt: text('prompt').notNull(),
    actionType: text('action_type').$type<CopilotActionType>().notNull(),
    targetResourceType: text('target_resource_type').$type<ResourceType | null>(),
    targetResourceId: integer('target_resource_id'),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    summary: text('summary').notNull(),
    impactPreview: text('impact_preview').notNull(),
    citations: jsonb('citations').$type<CopilotCitation[]>().notNull().default([]),
    status: text('status')
      .$type<'PENDING' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED'>()
      .notNull()
      .default('PENDING'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    executedAt: timestamp('executed_at'),
  },
  (table) => [index('ai_proposals_user_idx').on(table.userId)],
);

export const usersRelations = relations(users, ({ many }) => ({
  folders: many(folders),
  files: many(files),
}));

export const foldersRelations = relations(folders, ({ one, many }) => ({
  owner: one(users, { fields: [folders.ownerId], references: [users.id] }),
  files: many(files),
}));

export const filesRelations = relations(files, ({ one, many }) => ({
  owner: one(users, { fields: [files.ownerId], references: [users.id] }),
  folder: one(folders, { fields: [files.folderId], references: [folders.id] }),
  versions: many(fileVersions),
}));

export const fileVersionsRelations = relations(fileVersions, ({ one }) => ({
  file: one(files, { fields: [fileVersions.fileId], references: [files.id] }),
  blob: one(blobs, { fields: [fileVersions.blobId], references: [blobs.id] }),
  uploader: one(users, { fields: [fileVersions.uploadedById], references: [users.id] }),
}));

// ---------------- AI Action Radar Tables ----------------

export type ActionTaskCategory = 'TASK' | 'ASSIGNMENT' | 'DEADLINE' | 'MEETING' | 'REQUIREMENT';
export type ActionTaskStatus = 'PENDING' | 'COMPLETED';
export type ActionTaskPriority = 'LOW' | 'MEDIUM' | 'HIGH';
export type DateConfidence = 'EXACT' | 'RELATIVE' | 'MISSING';
export type ExtractionOrigin = 'DOCUMENT_FACT' | 'AI_SUGGESTION';

export interface RadarDateDiscovery {
  date: string | null;
  dateLabel: string;
  confidence: DateConfidence;
  label: string;
  pageNumber: number | null;
  quote: string;
  origin: ExtractionOrigin;
}

export interface RadarMeetingDiscovery {
  title: string;
  dateTime: string | null;
  dateLabel: string;
  participants: string[];
  pageNumber: number | null;
  quote: string;
  origin: ExtractionOrigin;
}

export interface RadarRequirementDiscovery {
  requirement: string;
  priority: ActionTaskPriority;
  pageNumber: number | null;
  quote: string;
  origin: ExtractionOrigin;
}

export interface RadarCandidateTask {
  tempId: string;
  title: string;
  description: string;
  category: ActionTaskCategory;
  priority: ActionTaskPriority;
  dueDate: string | null;
  dueDateLabel: string | null;
  dateConfidence: DateConfidence;
  origin: ExtractionOrigin;
  sourcePageNumber: number | null;
  sourceQuote: string | null;
  dedupFingerprint: string;
  isDuplicate: boolean;
  duplicateTaskId: number | null;
}

export const radarScans = pgTable(
  'radar_scans',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: integer('file_id')
      .references(() => files.id, { onDelete: 'cascade' })
      .notNull(),
    fileName: text('file_name').notNull(),
    fileVersionId: integer('file_version_id'),
    fileSha256: text('file_sha256').notNull(),
    summary: text('summary').notNull(),
    importantDates: jsonb('important_dates').$type<RadarDateDiscovery[]>().notNull().default([]),
    meetings: jsonb('meetings').$type<RadarMeetingDiscovery[]>().notNull().default([]),
    requirements: jsonb('requirements').$type<RadarRequirementDiscovery[]>().notNull().default([]),
    candidateTasks: jsonb('candidate_tasks').$type<RadarCandidateTask[]>().notNull().default([]),
    status: text('status')
      .$type<'PREVIEW' | 'REVIEWED' | 'FAILED'>()
      .notNull()
      .default('PREVIEW'),
    model: text('model').notNull().default('gemini-helium'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('radar_scans_user_idx').on(table.userId),
    index('radar_scans_file_idx').on(table.fileId),
  ],
);

export const actionTasks = pgTable(
  'action_tasks',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: integer('file_id').references(() => files.id, { onDelete: 'set null' }),
    scanId: text('scan_id').references(() => radarScans.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').$type<ActionTaskCategory>().notNull().default('TASK'),
    status: text('status').$type<ActionTaskStatus>().notNull().default('PENDING'),
    priority: text('priority').$type<ActionTaskPriority>().notNull().default('MEDIUM'),
    dueDate: timestamp('due_date'),
    dueDateLabel: text('due_date_label'),
    dateConfidence: text('date_confidence').$type<DateConfidence>().notNull().default('MISSING'),
    origin: text('origin').$type<ExtractionOrigin>().notNull().default('DOCUMENT_FACT'),
    sourceFileName: text('source_file_name').notNull(),
    sourcePageNumber: integer('source_page_number'),
    sourceQuote: text('source_quote'),
    dedupFingerprint: text('dedup_fingerprint').notNull(),
    calendarEventId: text('calendar_event_id'),
    calendarHtmlLink: text('calendar_html_link'),
    calendarSyncedAt: timestamp('calendar_synced_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('action_tasks_user_dedup_idx').on(table.userId, table.dedupFingerprint),
    index('action_tasks_user_status_idx').on(table.userId, table.status),
    index('action_tasks_user_due_idx').on(table.userId, table.dueDate),
  ],
);

export const radarScansRelations = relations(radarScans, ({ one, many }) => ({
  user: one(users, { fields: [radarScans.userId], references: [users.id] }),
  file: one(files, { fields: [radarScans.fileId], references: [files.id] }),
  tasks: many(actionTasks),
}));

export const actionTasksRelations = relations(actionTasks, ({ one }) => ({
  user: one(users, { fields: [actionTasks.userId], references: [users.id] }),
  file: one(files, { fields: [actionTasks.fileId], references: [files.id] }),
  scan: one(radarScans, { fields: [actionTasks.scanId], references: [radarScans.id] }),
}));
