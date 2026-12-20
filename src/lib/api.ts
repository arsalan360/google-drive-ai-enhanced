import { authFetch } from './firebase.ts';
import { encryptBufferClientSide, sha256Hex, type ClientEncryptionMeta } from './crypto.ts';

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'EDITOR' | 'VIEWER';
  avatarUrl: string | null;
}

export interface FolderItem {
  id: number;
  name: string;
  parentId: number | null;
  ownerId: number;
  ownerName: string;
  ownerEmail: string;
  isStarred: boolean;
  isTrashed: boolean;
  canWrite: boolean;
  createdAt: string;
  updatedAt: string;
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

export interface FileItem {
  id: number;
  name: string;
  folderId: number | null;
  ownerId: number;
  ownerName: string;
  ownerEmail: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  isEncrypted: boolean;
  encryptionMeta: ClientEncryptionMeta | null;
  riskLevel?: RiskLevel;
  scanFindings?: ScanFinding[];
  isStarred: boolean;
  isTrashed: boolean;
  trashedAt: string | null;
  versionCount: number;
  blobRefCount: number;
  lastAccessedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceResponse {
  breadcrumbs: Array<{ id: number; name: string }>;
  moveTargets: Array<{ id: number; name: string; parentId: number | null }>;
  folders: FolderItem[];
  files: FileItem[];
}

export interface VersionRecord {
  id: number;
  versionNumber: number;
  sizeBytes: number;
  sha256: string;
  note: string | null;
  isEncrypted: boolean;
  hasTextDiff: boolean;
  createdAt: string;
  uploadedByEmail: string;
  uploadedByName: string;
}

export interface DuplicateMatch {
  fileId: number;
  fileName: string;
  matchType: 'EXACT_SHA256' | 'NEAR_DUPLICATE';
  similarityPercent: number;
  sizeBytes: number;
}

export interface ShareRecord {
  id: number;
  resourceType: 'FILE' | 'FOLDER';
  resourceId: number;
  sharedWithEmail: string;
  permission: 'VIEWER' | 'EDITOR';
  createdAt: string;
}

export interface ShareLinkRecord {
  id: number;
  label: string | null;
  expiresAt: string;
  maxViews: number;
  viewCount: number;
  allowDownload: boolean;
  isRevoked: boolean;
  createdAt: string;
  lastViewedAt: string | null;
}

export interface CopilotCitation {
  fileId: number;
  fileName: string;
  versionNumber: number;
  snippet: string;
}

export interface CopilotProposal {
  id: string;
  prompt: string;
  actionType: 'RENAME_FILE' | 'MOVE_FILE' | 'CREATE_FOLDER' | 'STAR_FILE' | 'TRASH_FILE' | 'NONE';
  targetResourceType: 'FILE' | 'FOLDER' | null;
  targetResourceId: number | null;
  params: Record<string, unknown>;
  summary: string;
  impactPreview: string;
  citations: CopilotCitation[];
  status: 'PENDING' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED';
  createdAt: string;
  expiresAt: string;
}

export interface TelemetryData {
  storageDriver: 's3' | 'local';
  totalFiles: number;
  totalFolders: number;
  totalVersions: number;
  uniqueBlobs: number;
  logicalBytes: number;
  physicalBytes: number;
  savedBytes: number;
  dedupRatioPercent: number;
  encryptedCount: number;
  activeShareLinks: number;
  trashedFilesCount: number;
  dedupGroups: Array<{
    sha256: string;
    fileCount: number;
    savedBytes: number;
    sampleName: string;
  }>;
}

export interface AuditLogRow {
  id: number;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: number | null;
  resourceName: string | null;
  outcome: 'ALLOWED' | 'DENIED' | 'DRY_RUN' | 'EXECUTED' | 'FAILED';
  metadata: Record<string, unknown> | null;
  prevHash?: string | null;
  entryHash?: string | null;
  createdAt: string;
}

export interface AuditVerifyResult {
  valid: boolean;
  totalEntries: number;
  hashedEntries: number;
  verifiedEntries: number;
  brokenAtId: number | null;
  reason: string;
  headHash: string | null;
}

export interface FileScanReport {
  fileId: number;
  fileName: string;
  riskLevel: RiskLevel;
  findings: ScanFinding[];
  skippedReason?: string;
}

export interface IntegrityResult {
  fileId: number;
  fileName: string;
  verified: boolean;
  storageDriver: 's3' | 'local';
  storageKey: string;
  expectedSha256: string;
  recomputedSha256: string;
  byteLength: number;
  checkedAt: string;
}

export interface GraphNode {
  id: number;
  name: string;
  folderId: number | null;
  folderName: string;
  mimeType: string;
  sizeBytes: number;
  isEncrypted: boolean;
  riskLevel: RiskLevel;
  keywords: string[];
}

export interface GraphEdge {
  source: number;
  target: number;
  kind: 'EXACT_DUP' | 'NEAR_DUP' | 'TOPIC' | 'SAME_FOLDER';
  weight: number;
  label: string;
}

export interface OrganizeMovePlan {
  fileId: number;
  fileName: string;
  currentFolderId: number | null;
  currentFolderName: string;
  suggestedFolderName: string;
  reason: string;
}

async function readJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function apiGetMe(): Promise<AppUser> {
  const res = await authFetch('/api/me');
  const data = await readJson<{ user: AppUser }>(res);
  return data.user;
}

export async function apiListDrive(params: {
  section: string;
  folderId?: number | null;
  search?: string;
  sortBy?: string;
  sortDir?: string;
}): Promise<WorkspaceResponse> {
  const qs = new URLSearchParams();
  qs.set('section', params.section);
  if (params.folderId) qs.set('folderId', String(params.folderId));
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDir) qs.set('sortDir', params.sortDir);
  const res = await authFetch(`/api/drive?${qs.toString()}`);
  return readJson<WorkspaceResponse>(res);
}

export async function apiCreateFolder(name: string, parentId?: number | null) {
  const res = await authFetch('/api/folders', {
    method: 'POST',
    body: JSON.stringify({ name, parentId: parentId ?? null }),
  });
  return readJson<{ folder: FolderItem }>(res);
}

export async function apiUpdateFolder(
  id: number,
  body: { name?: string; parentId?: number | null; isStarred?: boolean },
) {
  const res = await authFetch(`/api/folders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ folder: FolderItem }>(res);
}

export async function apiTrashFolder(id: number) {
  const res = await authFetch(`/api/folders/${id}/trash`, { method: 'POST' });
  return readJson<{ folder: FolderItem }>(res);
}

export async function apiRestoreFolder(id: number) {
  const res = await authFetch(`/api/folders/${id}/restore`, { method: 'POST' });
  return readJson<{ folder: FolderItem }>(res);
}

export async function apiDeleteFolder(id: number) {
  const res = await authFetch(`/api/folders/${id}`, { method: 'DELETE' });
  return readJson<{ deleted: boolean }>(res);
}

export async function apiGetFileDetail(id: number) {
  const res = await authFetch(`/api/files/${id}`);
  return readJson<{
    file: FileItem;
    access: string;
    versions: VersionRecord[];
    previewText: string | null;
  }>(res);
}

export async function apiUpdateFile(
  id: number,
  body: { name?: string; folderId?: number | null; isStarred?: boolean },
) {
  const res = await authFetch(`/api/files/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ file: FileItem }>(res);
}

export async function apiTrashFile(id: number) {
  const res = await authFetch(`/api/files/${id}/trash`, { method: 'POST' });
  return readJson<{ file: FileItem }>(res);
}

export async function apiRestoreFile(id: number) {
  const res = await authFetch(`/api/files/${id}/restore`, { method: 'POST' });
  return readJson<{ file: FileItem }>(res);
}

export async function apiDeleteFile(id: number) {
  const res = await authFetch(`/api/files/${id}`, { method: 'DELETE' });
  return readJson<{ deleted: boolean }>(res);
}

export async function apiDownloadFileBytes(id: number, versionNumber?: number): Promise<Uint8Array> {
  const qs = versionNumber ? `?version=${versionNumber}` : '';
  const res = await authFetch(`/api/files/${id}/download${qs}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || 'Download failed');
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function apiRestoreVersion(fileId: number, versionNumber: number) {
  const res = await authFetch(`/api/files/${fileId}/versions/${versionNumber}/restore`, {
    method: 'POST',
  });
  return readJson<{ file: FileItem }>(res);
}

export async function apiDiffVersions(fileId: number, fromVersion: number, toVersion: number) {
  const res = await authFetch(
    `/api/files/${fileId}/diff?fromVersion=${fromVersion}&toVersion=${toVersion}`,
  );
  return readJson<{
    fileId: number;
    fileName: string;
    fromVersion: number;
    toVersion: number;
    added: number;
    removed: number;
    patch: string;
  }>(res);
}

export async function apiCheckDuplicates(file: File): Promise<{
  sha256: string;
  exactMatches: DuplicateMatch[];
  nearDuplicates: DuplicateMatch[];
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  let sampleText: string | undefined;
  const isTextLike =
    file.type.startsWith('text/') ||
    file.type === 'application/json' ||
    /\.(txt|md|csv|json|ts|tsx|js|jsx|py|sql|yml|yaml|xml|html|css)$/i.test(file.name);
  if (isTextLike && bytes.byteLength <= 1024 * 1024) {
    sampleText = new TextDecoder().decode(bytes.subarray(0, 40000));
  }
  const res = await authFetch('/api/uploads/check-duplicate', {
    method: 'POST',
    body: JSON.stringify({ sha256, sampleText, fileName: file.name }),
  });
  const data = await readJson<{ exactMatches: DuplicateMatch[]; nearDuplicates: DuplicateMatch[] }>(
    res,
  );
  return { sha256, ...data };
}

export async function apiUploadFileChunked(options: {
  file: File;
  folderId?: number | null;
  targetFileId?: number | null;
  encrypt: boolean;
  passphrase?: string;
  note?: string;
  onProgress?: (pct: number, label: string) => void;
}) {
  const rawBytes = new Uint8Array(await options.file.arrayBuffer());
  let payload: Uint8Array = rawBytes;
  let mimeType = options.file.type || 'application/octet-stream';
  let encryptionMeta: ClientEncryptionMeta | null = null;

  if (options.encrypt) {
    if (!options.passphrase || options.passphrase.length < 6) {
      throw new Error('Passphrase must be at least 6 characters for client-side encryption.');
    }
    options.onProgress?.(10, 'Encrypting in browser (AES-256-GCM)...');
    const enc = await encryptBufferClientSide(rawBytes, options.passphrase, mimeType);
    payload = enc.cipherBytes;
    encryptionMeta = enc.meta;
    mimeType = 'application/octet-stream';
  }

  options.onProgress?.(20, 'Computing SHA-256 checksum...');
  const expectedSha256 = await sha256Hex(payload);
  const chunkSize = 256 * 1024;
  const idempotencyKey = `${Date.now()}-${expectedSha256.slice(0, 16)}-${Math.random().toString(36).slice(2, 10)}`;

  const initRes = await authFetch('/api/uploads/init', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey,
      fileName: options.file.name,
      folderId: options.folderId ?? null,
      targetFileId: options.targetFileId ?? null,
      mimeType,
      totalSize: payload.byteLength,
      chunkSize,
      expectedSha256,
      isEncrypted: options.encrypt,
      encryptionMeta,
      note: options.note,
    }),
  });
  const { session } = await readJson<{ session: { id: string; totalChunks: number } }>(initRes);

  const totalChunks = Math.max(1, Math.ceil(payload.byteLength / chunkSize));
  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * chunkSize;
    const end = Math.min(payload.byteLength, start + chunkSize);
    const chunk = payload.slice(start, end);
    const pct = 25 + Math.round(((idx + 1) / totalChunks) * 65);
    options.onProgress?.(pct, `Uploading chunk ${idx + 1} of ${totalChunks}...`);
    const chunkRes = await authFetch(`/api/uploads/${session.id}/chunks/${idx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: chunk,
    });
    await readJson(chunkRes);
  }

  options.onProgress?.(94, 'Verifying checksum & deduplicating...');
  const completeRes = await authFetch(`/api/uploads/${session.id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ note: options.note }),
  });
  const completed = await readJson<{
    file: FileItem;
    versionNumber: number;
    deduplicated: boolean;
    nearDuplicates: DuplicateMatch[];
  }>(completeRes);
  options.onProgress?.(100, 'Upload complete');
  return completed;
}

export async function apiListShares(resourceType: 'FILE' | 'FOLDER', resourceId: number) {
  const res = await authFetch(
    `/api/shares?resourceType=${resourceType}&resourceId=${resourceId}`,
  );
  return readJson<{ shares: ShareRecord[]; links: ShareLinkRecord[] }>(res);
}

export async function apiGrantShare(body: {
  resourceType: 'FILE' | 'FOLDER';
  resourceId: number;
  email: string;
  permission: 'VIEWER' | 'EDITOR';
}) {
  const res = await authFetch('/api/shares', { method: 'POST', body: JSON.stringify(body) });
  return readJson<{ share: ShareRecord }>(res);
}

export async function apiRevokeShare(shareId: number) {
  const res = await authFetch(`/api/shares/${shareId}`, { method: 'DELETE' });
  return readJson<{ deleted: boolean }>(res);
}

export async function apiCreateShareLink(body: {
  resourceType: 'FILE' | 'FOLDER';
  resourceId: number;
  label?: string;
  expiresInHours: number;
  maxViews: number;
  allowDownload: boolean;
}) {
  const res = await authFetch('/api/share-links', { method: 'POST', body: JSON.stringify(body) });
  return readJson<{ link: ShareLinkRecord; shareUrl: string; token: string }>(res);
}

export async function apiRevokeShareLink(linkId: number) {
  const res = await authFetch(`/api/share-links/${linkId}`, { method: 'DELETE' });
  return readJson<{ revoked: boolean }>(res);
}

export async function apiQueryCopilot(prompt: string, folderId?: number | null) {
  const res = await authFetch('/api/copilot/query', {
    method: 'POST',
    body: JSON.stringify({ prompt, folderId: folderId ?? null }),
  });
  return readJson<{
    answer: string;
    citations: CopilotCitation[];
    proposal: CopilotProposal | null;
    policyContext: { accessibleFilesScanned: number; encryptedFilesExcluded: number };
  }>(res);
}

export async function apiConfirmProposal(proposalId: string) {
  const res = await authFetch('/api/copilot/confirm', {
    method: 'POST',
    body: JSON.stringify({ proposalId }),
  });
  return readJson<{ executed: boolean; actionType: string }>(res);
}

export async function apiCancelProposal(proposalId: string) {
  const res = await authFetch(`/api/copilot/proposals/${proposalId}/cancel`, {
    method: 'POST',
  });
  return readJson<{ cancelled: boolean }>(res);
}

export async function apiListProposals() {
  const res = await authFetch('/api/copilot/proposals');
  return readJson<{ proposals: CopilotProposal[] }>(res);
}

export async function apiGetTelemetry(): Promise<TelemetryData> {
  const res = await authFetch('/api/telemetry');
  return readJson<TelemetryData>(res);
}

export async function apiGetAuditLogs(limit = 100): Promise<AuditLogRow[]> {
  const res = await authFetch(`/api/audit-logs?limit=${limit}`);
  const data = await readJson<{ logs: AuditLogRow[] }>(res);
  return data.logs;
}

export async function apiVerifyAuditChain(): Promise<AuditVerifyResult> {
  const res = await authFetch('/api/audit-logs/verify');
  return readJson<AuditVerifyResult>(res);
}

export async function apiScanFile(fileId: number): Promise<FileScanReport> {
  const res = await authFetch(`/api/files/${fileId}/scan`, { method: 'POST' });
  return readJson<FileScanReport>(res);
}

export async function apiScanAllFiles(): Promise<{
  scannedCount: number;
  flaggedCount: number;
  reports: FileScanReport[];
}> {
  const res = await authFetch('/api/security/scan-all', { method: 'POST' });
  return readJson(res);
}

export async function apiRedactFile(fileId: number): Promise<{
  file: FileItem;
  replacementsCount: number;
  versionNumber: number;
  riskLevel?: RiskLevel;
}> {
  const res = await authFetch(`/api/files/${fileId}/redact`, { method: 'POST' });
  return readJson(res);
}

export async function apiVerifyFileIntegrity(fileId: number): Promise<IntegrityResult> {
  const res = await authFetch(`/api/files/${fileId}/verify-integrity`, { method: 'POST' });
  return readJson<IntegrityResult>(res);
}

export async function apiGetKnowledgeGraph(): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const res = await authFetch('/api/graph');
  return readJson(res);
}

export async function apiPlanOrganize(): Promise<{
  moves: OrganizeMovePlan[];
  scannedCount: number;
}> {
  const res = await authFetch('/api/organize/plan', { method: 'POST' });
  return readJson(res);
}

export async function apiApplyOrganize(
  moves: Array<{ fileId: number; suggestedFolderName: string }>,
): Promise<{ movedCount: number }> {
  const res = await authFetch('/api/organize/apply', {
    method: 'POST',
    body: JSON.stringify({ moves }),
  });
  return readJson(res);
}

// ---------------- AI Action Radar API ----------------

export type ActionTaskCategory = 'TASK' | 'ASSIGNMENT' | 'DEADLINE' | 'MEETING' | 'REQUIREMENT';
export type ActionTaskStatus = 'PENDING' | 'COMPLETED';
export type ActionTaskPriority = 'LOW' | 'MEDIUM' | 'HIGH';
export type DateConfidence = 'EXACT' | 'RELATIVE' | 'MISSING';
export type ExtractionOrigin = 'DOCUMENT_FACT' | 'AI_SUGGESTION';
export type DeadlineBucket = 'COMPLETED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'UNDATED';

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

export interface RadarConflictAlert {
  id: string;
  severity: 'HIGH';
  title: string;
  summary: string;
  entries: Array<{
    taskId: number;
    fileId: number | null;
    sourceFileName: string;
    sourcePageNumber: number | null;
    title: string;
    dueDate: string;
  }>;
}

export interface RadarOverloadWeek {
  weekStart: string;
  weekEnd: string;
  label: string;
  taskCount: number;
  highPriorityCount: number;
  tasks: Array<{
    id: number;
    title: string;
    dueDate: string;
    priority: ActionTaskPriority;
    category: ActionTaskCategory;
    sourceFileName: string;
  }>;
}

export interface RadarScanDiff {
  previousScanId: string;
  previousScanDate: string;
  isNewFileVersion: boolean;
  added: Array<{ title: string; dueDate: string | null; category: ActionTaskCategory }>;
  removed: Array<{ title: string; dueDate: string | null; category: ActionTaskCategory }>;
  dateChanged: Array<{ title: string; oldDueDate: string | null; newDueDate: string | null }>;
  unchangedCount: number;
}

export interface RadarScanRecord {
  id: string;
  fileId: number;
  fileName: string;
  summary: string;
  importantDates: RadarDateDiscovery[];
  meetings: RadarMeetingDiscovery[];
  requirements: RadarRequirementDiscovery[];
  candidateTasks: RadarCandidateTask[];
  scanDiff?: RadarScanDiff | null;
  status: 'PREVIEW' | 'REVIEWED' | 'FAILED';
  model: string;
  createdAt: string;
}

export interface ActionTaskRecord {
  id: number;
  fileId: number | null;
  scanId: string | null;
  title: string;
  description: string;
  category: ActionTaskCategory;
  status: ActionTaskStatus;
  priority: ActionTaskPriority;
  dueDate: string | null;
  dueDateLabel: string | null;
  dateConfidence: DateConfidence;
  origin: ExtractionOrigin;
  sourceFileName: string;
  sourcePageNumber: number | null;
  sourceQuote: string | null;
  calendarEventId?: string | null;
  calendarHtmlLink?: string | null;
  calendarSyncedAt?: string | null;
  deadlineBucket: DeadlineBucket;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RadarOverviewResponse {
  metrics: {
    totalTasks: number;
    upcomingCount: number;
    pendingCount: number;
    completedCount: number;
    overdueCount: number;
    dueSoonCount: number;
    undatedCount: number;
    upcomingDeadlinesCount: number;
    importantDatesCount: number;
    scansCount: number;
    factCount: number;
    suggestionCount: number;
    conflictCount: number;
    overloadWeekCount: number;
    calendarSyncedCount: number;
  };
  categoryCounts: Array<{
    category: ActionTaskCategory;
    pending: number;
    completed: number;
    total: number;
  }>;
  conflicts: RadarConflictAlert[];
  overloadWeeks: RadarOverloadWeek[];
  upcomingTasks: ActionTaskRecord[];
  pendingTasks: ActionTaskRecord[];
  completedTasks: ActionTaskRecord[];
  importantDates: Array<
    RadarDateDiscovery & { id: string; fileId: number; fileName: string }
  >;
  recentDiscoveries: Array<{
    id: string;
    fileId: number;
    fileName: string;
    summary: string;
    status: 'PREVIEW' | 'REVIEWED' | 'FAILED';
    tasksFound: number;
    datesFound: number;
    meetingsFound: number;
    requirementsFound: number;
    createdAt: string;
    pendingCandidates?: RadarCandidateTask[];
    scanDiff?: RadarScanDiff | null;
    importantDates: RadarDateDiscovery[];
    meetings: RadarMeetingDiscovery[];
    requirements: RadarRequirementDiscovery[];
  }>;
  supportedFiles: Array<{
    id: number;
    name: string;
    mimeType: string;
    sizeBytes: number;
    isPdf: boolean;
    updatedAt: string;
  }>;
  tasks: ActionTaskRecord[];
}

export async function apiGetRadarOverview(): Promise<RadarOverviewResponse> {
  const res = await authFetch('/api/radar/overview');
  return readJson<RadarOverviewResponse>(res);
}

export async function apiScanRadarDocument(fileId: number): Promise<{ scan: RadarScanRecord }> {
  const res = await authFetch(`/api/radar/scan/${fileId}`, { method: 'POST' });
  return readJson<{ scan: RadarScanRecord }>(res);
}

export async function apiConfirmRadarTasks(body: {
  scanId: string;
  tasks: Array<{
    title: string;
    description: string;
    category: ActionTaskCategory;
    priority: ActionTaskPriority;
    dueDate?: string | null;
    dueDateLabel?: string | null;
    dateConfidence: DateConfidence;
    origin: ExtractionOrigin;
    sourcePageNumber?: number | null;
    sourceQuote?: string | null;
  }>;
}): Promise<{ savedTasks: ActionTaskRecord[]; savedCount: number; skippedDuplicates: number }> {
  const res = await authFetch('/api/radar/confirm', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson(res);
}

export async function apiUpdateRadarTask(
  taskId: number,
  body: {
    title?: string;
    description?: string;
    category?: ActionTaskCategory;
    status?: ActionTaskStatus;
    priority?: ActionTaskPriority;
    dueDate?: string | null;
    dueDateLabel?: string | null;
  },
): Promise<{ task: ActionTaskRecord }> {
  const res = await authFetch(`/api/radar/tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson(res);
}

export async function apiDeleteRadarTask(taskId: number): Promise<{ deleted: boolean }> {
  const res = await authFetch(`/api/radar/tasks/${taskId}`, { method: 'DELETE' });
  return readJson(res);
}

export async function apiRecordCalendarSync(
  taskId: number,
  body: { eventId: string; htmlLink?: string | null },
): Promise<{ task: ActionTaskRecord }> {
  const res = await authFetch(`/api/radar/tasks/${taskId}/calendar-sync`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson(res);
}
