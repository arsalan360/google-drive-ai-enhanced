import crypto from 'node:crypto';
import type {
  ActionTaskCategory,
  ActionTaskPriority,
  DateConfidence,
  ExtractionOrigin,
  RadarCandidateTask,
  RadarDateDiscovery,
  RadarMeetingDiscovery,
  RadarRequirementDiscovery,
} from '../../db/schema.ts';
import { isTextMimeType } from './similarity.ts';

export const MAX_RADAR_PDF_BYTES = 15 * 1024 * 1024; // 15 MB inline PDF guard
export const MAX_RADAR_TEXT_CHARS = 120_000;

export function isPdfFile(mimeType: string, fileName: string): boolean {
  return mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(fileName);
}

export function isRadarSupportedFile(mimeType: string, fileName: string): boolean {
  return isPdfFile(mimeType, fileName) || isTextMimeType(mimeType, fileName);
}

/**
 * Normalize text for duplicate detection (lowercase, strip punctuation, collapse whitespace).
 */
export function normalizeTaskKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compute deterministic SHA-256 fingerprint for an extracted task so re-scans
 * and concurrent confirms never create duplicate entries for the same user.
 */
export function computeTaskDedupFingerprint(input: {
  fileId: number | null;
  title: string;
  dueDateIso: string | null;
  sourcePageNumber: number | null;
}): string {
  const datePart = input.dueDateIso ? input.dueDateIso.slice(0, 10) : 'undated';
  const normalizedTitle = normalizeTaskKey(input.title).slice(0, 120);
  const canonical = `${input.fileId ?? 'manual'}|${normalizedTitle}|${datePart}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Jaccard token overlap ratio (0..1) for catching near-duplicate task titles
 * from slightly different wording across re-scans of the same document.
 */
export function taskTitleSimilarity(a: string, b: string): number {
  const tokA = new Set(
    normalizeTaskKey(a)
      .split(' ')
      .filter((w) => w.length >= 2),
  );
  const tokB = new Set(
    normalizeTaskKey(b)
      .split(' ')
      .filter((w) => w.length >= 2),
  );
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let intersect = 0;
  for (const w of tokA) {
    if (tokB.has(w)) intersect += 1;
  }
  const union = tokA.size + tokB.size - intersect;
  return union === 0 ? 0 : intersect / union;
}

/**
 * Validate strict YYYY-MM-DD or ISO-8601 date strings and reject impossible dates
 * (e.g. 2026-02-31) or vague placeholders ("TBD", "soon", "next week").
 */
export function parseSafeIsoDate(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Accept bare YYYY-MM-DD explicitly in UTC noon to avoid timezone day-shift bugs
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    if (
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() !== month - 1 ||
      dt.getUTCDate() !== day
    ) {
      return null;
    }
    return dt.toISOString();
  }

  // Require explicit ISO year-month-day prefix before trusting Date.parse
  if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const y = parsed.getUTCFullYear();
  if (y < 2000 || y > 2100) return null;
  return parsed.toISOString();
}

export function normalizePageNumber(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const int = Math.floor(raw);
  return int >= 1 && int <= 5000 ? int : null;
}

export type DeadlineBucket = 'COMPLETED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'UNDATED';

export function classifyDeadlineBucket(
  dueDate: Date | string | null,
  status: 'PENDING' | 'COMPLETED',
  now: Date = new Date(),
): DeadlineBucket {
  if (status === 'COMPLETED') return 'COMPLETED';
  if (!dueDate) return 'UNDATED';
  const target = typeof dueDate === 'string' ? new Date(dueDate) : dueDate;
  if (Number.isNaN(target.getTime())) return 'UNDATED';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffMs = target.getTime() - startOfToday;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  if (diffMs < 0) return 'OVERDUE';
  if (diffMs <= sevenDaysMs) return 'DUE_SOON';
  return 'UPCOMING';
}

export interface RawModelExtraction {
  summary?: string;
  tasks?: Array<{
    title?: string;
    description?: string;
    category?: string;
    priority?: string;
    dueDate?: string | null;
    dueDateLabel?: string | null;
    dateConfidence?: string;
    origin?: string;
    sourcePageNumber?: number | null;
    sourceQuote?: string | null;
  }>;
  importantDates?: Array<{
    date?: string | null;
    dateLabel?: string;
    confidence?: string;
    label?: string;
    pageNumber?: number | null;
    quote?: string;
    origin?: string;
  }>;
  meetings?: Array<{
    title?: string;
    dateTime?: string | null;
    dateLabel?: string;
    participants?: string[];
    pageNumber?: number | null;
    quote?: string;
    origin?: string;
  }>;
  requirements?: Array<{
    requirement?: string;
    priority?: string;
    pageNumber?: number | null;
    quote?: string;
    origin?: string;
  }>;
}

const VALID_CATEGORIES = new Set<ActionTaskCategory>([
  'TASK',
  'ASSIGNMENT',
  'DEADLINE',
  'MEETING',
  'REQUIREMENT',
]);
const VALID_PRIORITIES = new Set<ActionTaskPriority>(['LOW', 'MEDIUM', 'HIGH']);
const VALID_CONF = new Set<DateConfidence>(['EXACT', 'RELATIVE', 'MISSING']);
const VALID_ORIGIN = new Set<ExtractionOrigin>(['DOCUMENT_FACT', 'AI_SUGGESTION']);

export interface ExistingTaskRef {
  id: number;
  fileId: number | null;
  title: string;
  dedupFingerprint: string;
}

/**
 * Strictly validate, ground, normalize, and deduplicate raw model output before
 * presenting a confirmation preview to the user.
 */
export function sanitizeModelExtraction(
  raw: RawModelExtraction,
  context: {
    fileId: number;
    existingTasks: ExistingTaskRef[];
  },
): {
  summary: string;
  candidateTasks: RadarCandidateTask[];
  importantDates: RadarDateDiscovery[];
  meetings: RadarMeetingDiscovery[];
  requirements: RadarRequirementDiscovery[];
} {
  const existingByFp = new Map<string, number>();
  for (const t of context.existingTasks) {
    existingByFp.set(t.dedupFingerprint, t.id);
  }

  const seenPreviewFp = new Set<string>();
  const candidateTasks: RadarCandidateTask[] = [];

  for (const item of raw.tasks ?? []) {
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 180) : '';
    if (title.length < 3) continue;

    const category: ActionTaskCategory = VALID_CATEGORIES.has(item.category as ActionTaskCategory)
      ? (item.category as ActionTaskCategory)
      : 'TASK';
    const priority: ActionTaskPriority = VALID_PRIORITIES.has(item.priority as ActionTaskPriority)
      ? (item.priority as ActionTaskPriority)
      : 'MEDIUM';

    const quote =
      typeof item.sourceQuote === 'string' && item.sourceQuote.trim().length > 0
        ? item.sourceQuote.trim().slice(0, 400)
        : null;

    // Anti-hallucination rule: if no verbatim quote is present, treat strictly as AI_SUGGESTION
    let origin: ExtractionOrigin = VALID_ORIGIN.has(item.origin as ExtractionOrigin)
      ? (item.origin as ExtractionOrigin)
      : 'DOCUMENT_FACT';
    if (!quote) {
      origin = 'AI_SUGGESTION';
    }

    const safeDueDate = parseSafeIsoDate(item.dueDate);
    let dateConfidence: DateConfidence = VALID_CONF.has(item.dateConfidence as DateConfidence)
      ? (item.dateConfidence as DateConfidence)
      : safeDueDate
        ? 'EXACT'
        : 'MISSING';
    if (!safeDueDate && dateConfidence === 'EXACT') {
      dateConfidence = item.dueDateLabel?.trim() ? 'RELATIVE' : 'MISSING';
    }

    const dueDateLabel =
      typeof item.dueDateLabel === 'string' && item.dueDateLabel.trim().length > 0
        ? item.dueDateLabel.trim().slice(0, 100)
        : safeDueDate
          ? safeDueDate.slice(0, 10)
          : null;

    const pageNumber = normalizePageNumber(item.sourcePageNumber);
    const dedupFingerprint = computeTaskDedupFingerprint({
      fileId: context.fileId,
      title,
      dueDateIso: safeDueDate,
      sourcePageNumber: pageNumber,
    });

    // Skip duplicates within the same extraction batch
    if (seenPreviewFp.has(dedupFingerprint)) continue;
    seenPreviewFp.add(dedupFingerprint);

    // Check against already-saved tasks (exact fingerprint OR >= 0.82 title overlap on same file)
    let duplicateTaskId = existingByFp.get(dedupFingerprint) ?? null;
    if (duplicateTaskId === null) {
      const similar = context.existingTasks.find(
        (t) => t.fileId === context.fileId && taskTitleSimilarity(t.title, title) >= 0.82,
      );
      if (similar) duplicateTaskId = similar.id;
    }

    candidateTasks.push({
      tempId: crypto.randomUUID(),
      title,
      description:
        typeof item.description === 'string' ? item.description.trim().slice(0, 600) : '',
      category,
      priority,
      dueDate: safeDueDate,
      dueDateLabel,
      dateConfidence,
      origin,
      sourcePageNumber: pageNumber,
      sourceQuote: quote,
      dedupFingerprint,
      isDuplicate: duplicateTaskId !== null,
      duplicateTaskId,
    });
  }

  const importantDates: RadarDateDiscovery[] = (raw.importantDates ?? [])
    .filter((d) => typeof d.label === 'string' && d.label.trim().length > 0)
    .map((d) => {
      const safeDate = parseSafeIsoDate(d.date);
      const quote = typeof d.quote === 'string' ? d.quote.trim().slice(0, 320) : '';
      return {
        date: safeDate,
        dateLabel:
          typeof d.dateLabel === 'string' && d.dateLabel.trim()
            ? d.dateLabel.trim().slice(0, 100)
            : safeDate
              ? safeDate.slice(0, 10)
              : 'Unclear date',
        confidence: safeDate
          ? 'EXACT'
          : d.confidence === 'RELATIVE'
            ? 'RELATIVE'
            : 'MISSING',
        label: d.label!.trim().slice(0, 160),
        pageNumber: normalizePageNumber(d.pageNumber),
        quote,
        origin: quote && d.origin !== 'AI_SUGGESTION' ? 'DOCUMENT_FACT' : 'AI_SUGGESTION',
      };
    });

  const meetings: RadarMeetingDiscovery[] = (raw.meetings ?? [])
    .filter((m) => typeof m.title === 'string' && m.title.trim().length > 0)
    .map((m) => {
      const safeDate = parseSafeIsoDate(m.dateTime);
      const quote = typeof m.quote === 'string' ? m.quote.trim().slice(0, 320) : '';
      return {
        title: m.title!.trim().slice(0, 160),
        dateTime: safeDate,
        dateLabel:
          typeof m.dateLabel === 'string' && m.dateLabel.trim()
            ? m.dateLabel.trim().slice(0, 100)
            : safeDate
              ? safeDate.slice(0, 10)
              : 'Date not specified',
        participants: Array.isArray(m.participants)
          ? m.participants.filter((p) => typeof p === 'string').slice(0, 12)
          : [],
        pageNumber: normalizePageNumber(m.pageNumber),
        quote,
        origin: quote && m.origin !== 'AI_SUGGESTION' ? 'DOCUMENT_FACT' : 'AI_SUGGESTION',
      };
    });

  const requirements: RadarRequirementDiscovery[] = (raw.requirements ?? [])
    .filter((r) => typeof r.requirement === 'string' && r.requirement.trim().length > 0)
    .map((r) => {
      const quote = typeof r.quote === 'string' ? r.quote.trim().slice(0, 320) : '';
      return {
        requirement: r.requirement!.trim().slice(0, 400),
        priority: VALID_PRIORITIES.has(r.priority as ActionTaskPriority)
          ? (r.priority as ActionTaskPriority)
          : 'MEDIUM',
        pageNumber: normalizePageNumber(r.pageNumber),
        quote,
        origin: quote && r.origin !== 'AI_SUGGESTION' ? 'DOCUMENT_FACT' : 'AI_SUGGESTION',
      };
    });

  const summary =
    typeof raw.summary === 'string' && raw.summary.trim().length > 0
      ? raw.summary.trim().slice(0, 800)
      : 'Document analyzed. Review extracted items below before saving.';

  return {
    summary,
    candidateTasks,
    importantDates,
    meetings,
    requirements,
  };
}

// ---------------- Cross-Document Conflicts, Overload Alerts & Scan Diffs ----------------

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'will', 'have',
  'into', 'about', 'after', 'before', 'over', 'under', 'due', 'date', 'task',
  'submit', 'complete', 'review', 'prepare', 'finalize', 'project', 'document',
  'assignment', 'meeting', 'deadline', 'final', 'update',
]);

function significantTokens(text: string): Set<string> {
  return new Set(
    normalizeTaskKey(text)
      .split(' ')
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

export interface ConflictTaskEntry {
  taskId: number;
  fileId: number | null;
  sourceFileName: string;
  sourcePageNumber: number | null;
  title: string;
  dueDate: string;
}

export interface RadarConflictAlert {
  id: string;
  severity: 'HIGH';
  title: string;
  summary: string;
  entries: ConflictTaskEntry[];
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

export interface RadarConflictTaskInput {
  id: number;
  fileId: number | null;
  sourceFileName: string;
  sourcePageNumber: number | null;
  title: string;
  status: 'PENDING' | 'COMPLETED';
  priority: ActionTaskPriority;
  category: ActionTaskCategory;
  dueDate: Date | string | null;
}

/**
 * Detect conflicting exact deadlines across DIFFERENT documents for similar milestones.
 */
export function detectRadarConflicts(tasks: RadarConflictTaskInput[]): RadarConflictAlert[] {
  const dated = tasks
    .filter((t) => t.status === 'PENDING' && t.dueDate !== null && t.fileId !== null)
    .map((t) => {
      const iso = t.dueDate instanceof Date ? t.dueDate.toISOString() : String(t.dueDate);
      return { ...t, dueDay: iso.slice(0, 10), iso, tokens: significantTokens(t.title) };
    });

  const alerts: RadarConflictAlert[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < dated.length; i++) {
    for (let j = i + 1; j < dated.length; j++) {
      const a = dated[i];
      const b = dated[j];
      if (a.fileId === b.fileId) continue;
      if (a.dueDay === b.dueDay) continue;

      let shared = 0;
      for (const tok of a.tokens) {
        if (b.tokens.has(tok)) shared += 1;
      }
      const sim = taskTitleSimilarity(a.title, b.title);
      if (!(shared >= 2 || sim >= 0.55)) continue;

      const pairKey = [a.id, b.id].sort((x, y) => x - y).join('-');
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      alerts.push({
        id: `conflict-${pairKey}`,
        severity: 'HIGH',
        title: `Conflicting date: "${a.title}"`,
        summary: `${a.sourceFileName} lists ${a.dueDay}, while ${b.sourceFileName} lists ${b.dueDay}.`,
        entries: [
          {
            taskId: a.id,
            fileId: a.fileId,
            sourceFileName: a.sourceFileName,
            sourcePageNumber: a.sourcePageNumber,
            title: a.title,
            dueDate: a.dueDay,
          },
          {
            taskId: b.id,
            fileId: b.fileId,
            sourceFileName: b.sourceFileName,
            sourcePageNumber: b.sourcePageNumber,
            title: b.title,
            dueDate: b.dueDay,
          },
        ],
      });
    }
  }

  return alerts;
}

/**
 * Group pending dated tasks into ISO weeks (Mon-Sun) and flag overloaded deadline windows.
 */
export function detectOverloadWeeks(tasks: RadarConflictTaskInput[]): RadarOverloadWeek[] {
  const buckets = new Map<
    string,
    { start: Date; end: Date; tasks: RadarOverloadWeek['tasks'] }
  >();

  for (const t of tasks) {
    if (t.status !== 'PENDING' || !t.dueDate) continue;
    const d = t.dueDate instanceof Date ? t.dueDate : new Date(t.dueDate);
    if (Number.isNaN(d.getTime())) continue;

    // Normalize to UTC Monday start of week
    const utcDay = d.getUTCDay(); // 0=Sun..6=Sat
    const diffToMon = (utcDay + 6) % 7;
    const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 6));
    const key = start.toISOString().slice(0, 10);

    if (!buckets.has(key)) {
      buckets.set(key, { start, end, tasks: [] });
    }
    buckets.get(key)!.tasks.push({
      id: t.id,
      title: t.title,
      dueDate: d.toISOString().slice(0, 10),
      priority: t.priority,
      category: t.category,
      sourceFileName: t.sourceFileName,
    });
  }

  const overloaded: RadarOverloadWeek[] = [];
  for (const [key, b] of buckets) {
    const highCount = b.tasks.filter((x) => x.priority === 'HIGH').length;
    if (b.tasks.length >= 3 || highCount >= 2) {
      const startStr = b.start.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
      const endStr = b.end.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });
      overloaded.push({
        weekStart: key,
        weekEnd: b.end.toISOString().slice(0, 10),
        label: `${startStr} – ${endStr}`,
        taskCount: b.tasks.length,
        highPriorityCount: highCount,
        tasks: b.tasks.sort((x, y) => x.dueDate.localeCompare(y.dueDate)),
      });
    }
  }

  return overloaded.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

export interface ScanDiffTaskRef {
  title: string;
  dueDate: string | null;
  category: ActionTaskCategory;
}

export interface RadarScanDiff {
  previousScanId: string;
  previousScanDate: string;
  isNewFileVersion: boolean;
  added: ScanDiffTaskRef[];
  removed: ScanDiffTaskRef[];
  dateChanged: Array<{
    title: string;
    oldDueDate: string | null;
    newDueDate: string | null;
  }>;
  unchangedCount: number;
}

/**
 * Compare a fresh scan preview against the previous scan of the same document
 * to surface newly added, removed, or moved deadlines.
 */
export function computeScanDiff(
  previous: {
    id: string;
    createdAt: Date | string;
    fileVersionId: number | null;
    candidateTasks: RadarCandidateTask[];
  },
  current: {
    fileVersionId: number | null;
    candidateTasks: RadarCandidateTask[];
  },
): RadarScanDiff {
  const prevTasks = previous.candidateTasks ?? [];
  const currTasks = current.candidateTasks ?? [];
  const matchedPrevIdx = new Set<number>();

  const added: ScanDiffTaskRef[] = [];
  const dateChanged: RadarScanDiff['dateChanged'] = [];
  let unchangedCount = 0;

  for (const curr of currTasks) {
    let bestIdx = -1;
    let bestScore = 0;
    const currKey = normalizeTaskKey(curr.title);

    for (let i = 0; i < prevTasks.length; i++) {
      if (matchedPrevIdx.has(i)) continue;
      const prev = prevTasks[i];
      if (normalizeTaskKey(prev.title) === currKey) {
        bestIdx = i;
        bestScore = 1;
        break;
      }
      const score = taskTitleSimilarity(prev.title, curr.title);
      if (score >= 0.65 && score > bestScore) {
        bestIdx = i;
        bestScore = score;
      }
    }

    if (bestIdx === -1) {
      added.push({
        title: curr.title,
        dueDate: curr.dueDate ? curr.dueDate.slice(0, 10) : null,
        category: curr.category,
      });
    } else {
      matchedPrevIdx.add(bestIdx);
      const prev = prevTasks[bestIdx];
      const oldDay = prev.dueDate ? prev.dueDate.slice(0, 10) : null;
      const newDay = curr.dueDate ? curr.dueDate.slice(0, 10) : null;
      if (oldDay !== newDay) {
        dateChanged.push({
          title: curr.title,
          oldDueDate: oldDay,
          newDueDate: newDay,
        });
      } else {
        unchangedCount += 1;
      }
    }
  }

  const removed: ScanDiffTaskRef[] = [];
  for (let i = 0; i < prevTasks.length; i++) {
    if (!matchedPrevIdx.has(i)) {
      removed.push({
        title: prevTasks[i].title,
        dueDate: prevTasks[i].dueDate ? prevTasks[i].dueDate!.slice(0, 10) : null,
        category: prevTasks[i].category,
      });
    }
  }

  return {
    previousScanId: previous.id,
    previousScanDate:
      previous.createdAt instanceof Date
        ? previous.createdAt.toISOString()
        : String(previous.createdAt),
    isNewFileVersion:
      previous.fileVersionId !== null &&
      current.fileVersionId !== null &&
      previous.fileVersionId !== current.fileVersionId,
    added,
    removed,
    dateChanged,
    unchangedCount,
  };
}

