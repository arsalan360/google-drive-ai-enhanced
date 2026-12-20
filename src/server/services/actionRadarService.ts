import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  actionTasks,
  files,
  fileVersions,
  radarScans,
  type ActionTaskCategory,
  type ActionTaskPriority,
  type ActionTaskStatus,
  type DateConfidence,
  type ExtractionOrigin,
} from '../../db/schema.ts';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../domain/errors.ts';
import {
  classifyDeadlineBucket,
  computeScanDiff,
  computeTaskDedupFingerprint,
  detectOverloadWeeks,
  detectRadarConflicts,
  isPdfFile,
  isRadarSupportedFile,
  MAX_RADAR_PDF_BYTES,
  MAX_RADAR_TEXT_CHARS,
  parseSafeIsoDate,
  sanitizeModelExtraction,
  taskTitleSimilarity,
  type RawModelExtraction,
} from '../domain/radarHelpers.ts';
import { getGeminiClient } from '../lib/gemini.ts';
import type { AppUser } from '../middleware/auth.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';
import { driveService } from './driveService.ts';

const RADAR_MODEL = 'gemini-helium';

const EXTRACTION_SYSTEM_INSTRUCTION = `You are AI Action Radar, a strict, evidence-grounded document intelligence extractor inside Google Drive.

CRITICAL GROUNDING RULES (NEVER VIOLATE):
1. Extract ONLY actionable tasks, assignments, deadlines, meetings, project requirements, and important dates that are genuinely supported by the provided document.
2. NEVER invent, guess, or fabricate dates, deadlines, participants, requirements, or page numbers.
3. For every extracted item, copy a concise verbatim "sourceQuote" directly from the document whenever it is a real document fact.
4. Clearly distinguish origin:
   - "DOCUMENT_FACT": explicitly stated in the document (must include verbatim sourceQuote).
   - "AI_SUGGESTION": helpful recommended action or logical next step inferred from the document (never pretend it is written verbatim in the document).
5. Handle missing or unclear deadlines honestly:
   - If an exact calendar date is written in the document, set "dueDate" to strict ISO "YYYY-MM-DD" and "dateConfidence": "EXACT".
   - If only relative/ambiguous wording appears (e.g., "end of sprint", "next week", "TBD", "before final exam"), set "dueDate": null, preserve the exact phrasing in "dueDateLabel", and set "dateConfidence": "RELATIVE".
   - If no date is mentioned at all, set "dueDate": null, "dueDateLabel": null, and "dateConfidence": "MISSING".
6. For PDFs, report the exact 1-based "sourcePageNumber" / "pageNumber" where the information appears. For single-stream text files without page breaks, use 1.
7. Avoid duplicate items within your output.
8. If the document contains no actionable tasks or deadlines, return empty arrays honestly rather than inventing items.`;

const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          category: {
            type: 'string',
            enum: ['TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT'],
          },
          priority: {
            type: 'string',
            enum: ['LOW', 'MEDIUM', 'HIGH'],
          },
          dueDate: { type: ['string', 'null'] },
          dueDateLabel: { type: ['string', 'null'] },
          dateConfidence: {
            type: 'string',
            enum: ['EXACT', 'RELATIVE', 'MISSING'],
          },
          origin: {
            type: 'string',
            enum: ['DOCUMENT_FACT', 'AI_SUGGESTION'],
          },
          sourcePageNumber: { type: ['integer', 'null'] },
          sourceQuote: { type: ['string', 'null'] },
        },
        required: ['title', 'description', 'category', 'priority', 'dateConfidence', 'origin'],
      },
    },
    importantDates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          date: { type: ['string', 'null'] },
          dateLabel: { type: 'string' },
          confidence: { type: 'string', enum: ['EXACT', 'RELATIVE', 'MISSING'] },
          label: { type: 'string' },
          pageNumber: { type: ['integer', 'null'] },
          quote: { type: 'string' },
          origin: { type: 'string', enum: ['DOCUMENT_FACT', 'AI_SUGGESTION'] },
        },
        required: ['dateLabel', 'confidence', 'label', 'quote', 'origin'],
      },
    },
    meetings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          dateTime: { type: ['string', 'null'] },
          dateLabel: { type: 'string' },
          participants: { type: 'array', items: { type: 'string' } },
          pageNumber: { type: ['integer', 'null'] },
          quote: { type: 'string' },
          origin: { type: 'string', enum: ['DOCUMENT_FACT', 'AI_SUGGESTION'] },
        },
        required: ['title', 'dateLabel', 'participants', 'quote', 'origin'],
      },
    },
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          requirement: { type: 'string' },
          priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] },
          pageNumber: { type: ['integer', 'null'] },
          quote: { type: 'string' },
          origin: { type: 'string', enum: ['DOCUMENT_FACT', 'AI_SUGGESTION'] },
        },
        required: ['requirement', 'priority', 'quote', 'origin'],
      },
    },
  },
  required: ['summary', 'tasks', 'importantDates', 'meetings', 'requirements'],
} as const;

export class ActionRadarService {
  /**
   * Run real multimodal Gemini document extraction on an ACL-accessible,
   * unencrypted PDF or supported text file. Returns a PREVIEW requiring explicit
   * user confirmation before any task is persisted.
   */
  async previewScan(user: AppUser, fileId: number) {
    const { file } = await aclService.requireFileAccess(fileId, user, 'READ');

    if (file.isTrashed) {
      throw new ValidationError('Restore this file from Trash before analyzing it.');
    }
    if (file.isEncrypted) {
      throw new ValidationError(
        'Zero-knowledge encrypted files cannot be analyzed server-side by AI Action Radar.',
      );
    }
    if (!isRadarSupportedFile(file.mimeType, file.name)) {
      throw new ValidationError(
        'AI Action Radar supports PDF documents and text-based files (MD, TXT, JSON, CSV, code).',
      );
    }

    const pdf = isPdfFile(file.mimeType, file.name);
    if (pdf && file.sizeBytes > MAX_RADAR_PDF_BYTES) {
      throw new ValidationError(
        'PDF exceeds the 15 MB inline analysis limit. Please split or compress the file first.',
      );
    }

    const currentDateIso = new Date().toISOString().slice(0, 10);
    const ai = getGeminiClient();

    let interactionInput:
      | string
      | Array<
          | { type: 'document'; mime_type: string; data: string }
          | { type: 'text'; text: string }
        >;

    if (pdf) {
      const { data } = await driveService.getFileBytes(user, file.id);
      if (data.length > MAX_RADAR_PDF_BYTES) {
        throw new ValidationError('PDF payload exceeds the 15 MB inline analysis limit.');
      }
      interactionInput = [
        {
          type: 'document',
          mime_type: 'application/pdf',
          data: data.toString('base64'),
        },
        {
          type: 'text',
          text: `Document Name: ${file.name}\nCurrent Reference Date: ${currentDateIso}\n\nCarefully read every page of this PDF and extract real actionable tasks, assignments, deadlines, meetings, project requirements, and important dates with accurate 1-based page numbers and verbatim source quotes. Do not invent any missing dates.`,
        },
      ];
    } else {
      const [ver] = await db
        .select({ textContent: fileVersions.textContent })
        .from(fileVersions)
        .where(eq(fileVersions.id, file.currentVersionId ?? -1))
        .limit(1);

      let content = ver?.textContent ?? file.textExcerpt ?? '';
      if (!content.trim()) {
        const { data } = await driveService.getFileBytes(user, file.id);
        content = data.toString('utf8');
      }
      const trimmedContent = content.slice(0, MAX_RADAR_TEXT_CHARS);
      if (!trimmedContent.trim()) {
        throw new ValidationError('This document appears to be empty and has no extractable text.');
      }

      interactionInput = `Document Name: ${file.name}\nMIME Type: ${file.mimeType}\nCurrent Reference Date: ${currentDateIso}\n\n--- DOCUMENT CONTENT START ---\n${trimmedContent}\n--- DOCUMENT CONTENT END ---\n\nAnalyze the document above and extract actionable tasks, assignments, deadlines, meetings, project requirements, and important dates with verbatim quotes (use pageNumber 1 for single-stream text files). Do not invent any missing dates.`;
    }

    const interaction = await ai.interactions.create({
      model: RADAR_MODEL,
      system_instruction: EXTRACTION_SYSTEM_INSTRUCTION,
      input: interactionInput,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: EXTRACTION_JSON_SCHEMA,
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error('AI Action Radar received an empty extraction response from Gemini.');
    }

    let parsed: RawModelExtraction;
    try {
      parsed = JSON.parse(rawText) as RawModelExtraction;
    } catch {
      throw new Error('AI Action Radar returned malformed JSON during document analysis.');
    }

    // Load existing user tasks to flag duplicates BEFORE user confirmation
    const existingTasks = await db
      .select({
        id: actionTasks.id,
        fileId: actionTasks.fileId,
        title: actionTasks.title,
        dedupFingerprint: actionTasks.dedupFingerprint,
      })
      .from(actionTasks)
      .where(eq(actionTasks.userId, user.id));

    const clean = sanitizeModelExtraction(parsed, {
      fileId: file.id,
      existingTasks,
    });

    // Look up most recent previous scan for this same file to compute a version-aware diff
    const [prevScan] = await db
      .select({
        id: radarScans.id,
        createdAt: radarScans.createdAt,
        fileVersionId: radarScans.fileVersionId,
        candidateTasks: radarScans.candidateTasks,
      })
      .from(radarScans)
      .where(and(eq(radarScans.userId, user.id), eq(radarScans.fileId, file.id)))
      .orderBy(desc(radarScans.createdAt))
      .limit(1);

    const scanDiff = prevScan
      ? computeScanDiff(prevScan, {
          fileVersionId: file.currentVersionId,
          candidateTasks: clean.candidateTasks,
        })
      : null;

    const scanId = crypto.randomUUID();
    const [savedScan] = await db
      .insert(radarScans)
      .values({
        id: scanId,
        userId: user.id,
        fileId: file.id,
        fileName: file.name,
        fileVersionId: file.currentVersionId,
        fileSha256: file.sha256,
        summary: clean.summary,
        importantDates: clean.importantDates,
        meetings: clean.meetings,
        requirements: clean.requirements,
        candidateTasks: clean.candidateTasks,
        status: 'PREVIEW',
        model: RADAR_MODEL,
      })
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'RADAR_SCAN_PREVIEW',
      resourceType: 'FILE',
      resourceId: file.id,
      resourceName: file.name,
      outcome: 'DRY_RUN',
      metadata: {
        scanId: savedScan.id,
        model: RADAR_MODEL,
        isPdf: pdf,
        candidateTasksCount: clean.candidateTasks.length,
        duplicatesDetected: clean.candidateTasks.filter((t) => t.isDuplicate).length,
        importantDatesCount: clean.importantDates.length,
        meetingsCount: clean.meetings.length,
        requirementsCount: clean.requirements.length,
        hasScanDiff: scanDiff !== null,
      },
    });

    return { scan: { ...savedScan, scanDiff } };
  }

  /**
   * Persist only user-confirmed extracted tasks after checking ownership, ACLs,
   * and duplicate fingerprints.
   */
  async confirmScanTasks(
    user: AppUser,
    input: {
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
    },
  ) {
    const [scan] = await db
      .select()
      .from(radarScans)
      .where(eq(radarScans.id, input.scanId))
      .limit(1);

    if (!scan) throw new NotFoundError('Action Radar scan preview not found.');
    if (scan.userId !== user.id) {
      throw new ForbiddenError('Cannot confirm tasks from another user scan.');
    }

    // Re-check file access before saving references
    await aclService.requireFileAccess(scan.fileId, user, 'READ');

    const existingTasks = await db
      .select({
        id: actionTasks.id,
        fileId: actionTasks.fileId,
        title: actionTasks.title,
        dedupFingerprint: actionTasks.dedupFingerprint,
      })
      .from(actionTasks)
      .where(eq(actionTasks.userId, user.id));

    const existingFp = new Set(existingTasks.map((t) => t.dedupFingerprint));
    const inserted = [];
    let skippedDuplicates = 0;

    for (const item of input.tasks) {
      const safeDueIso = parseSafeIsoDate(item.dueDate ?? null);
      const safePage =
        typeof item.sourcePageNumber === 'number' && item.sourcePageNumber >= 1
          ? Math.floor(item.sourcePageNumber)
          : null;
      const safeQuote = item.sourceQuote?.trim() || null;

      // Enforce honesty: tasks without a quote stay flagged as AI_SUGGESTION
      const origin: ExtractionOrigin = safeQuote ? item.origin : 'AI_SUGGESTION';
      const dateConfidence: DateConfidence = safeDueIso
        ? item.dateConfidence === 'MISSING'
          ? 'EXACT'
          : item.dateConfidence
        : item.dueDateLabel?.trim()
          ? 'RELATIVE'
          : 'MISSING';

      const fp = computeTaskDedupFingerprint({
        fileId: scan.fileId,
        title: item.title,
        dueDateIso: safeDueIso,
        sourcePageNumber: safePage,
      });

      const isNearDup = existingTasks.some(
        (t) => t.fileId === scan.fileId && taskTitleSimilarity(t.title, item.title) >= 0.85,
      );

      if (existingFp.has(fp) || isNearDup) {
        skippedDuplicates += 1;
        continue;
      }

      const [row] = await db
        .insert(actionTasks)
        .values({
          userId: user.id,
          fileId: scan.fileId,
          scanId: scan.id,
          title: item.title.trim(),
          description: item.description.trim(),
          category: item.category,
          status: 'PENDING',
          priority: item.priority,
          dueDate: safeDueIso ? new Date(safeDueIso) : null,
          dueDateLabel: item.dueDateLabel?.trim() || (safeDueIso ? safeDueIso.slice(0, 10) : null),
          dateConfidence,
          origin,
          sourceFileName: scan.fileName,
          sourcePageNumber: safePage,
          sourceQuote: safeQuote,
          dedupFingerprint: fp,
        })
        .onConflictDoNothing()
        .returning();

      if (row) {
        existingFp.add(fp);
        existingTasks.push({
          id: row.id,
          fileId: row.fileId,
          title: row.title,
          dedupFingerprint: row.dedupFingerprint,
        });
        inserted.push(row);
      } else {
        skippedDuplicates += 1;
      }
    }

    await db
      .update(radarScans)
      .set({ status: 'REVIEWED' })
      .where(eq(radarScans.id, scan.id));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'RADAR_TASKS_CONFIRMED',
      resourceType: 'FILE',
      resourceId: scan.fileId,
      resourceName: scan.fileName,
      outcome: 'EXECUTED',
      metadata: {
        scanId: scan.id,
        savedCount: inserted.length,
        skippedDuplicates,
      },
    });

    return {
      savedTasks: inserted,
      savedCount: inserted.length,
      skippedDuplicates,
    };
  }

  async listTasks(
    user: AppUser,
    filters: {
      status: 'ALL' | ActionTaskStatus;
      category: 'ALL' | ActionTaskCategory;
      origin: 'ALL' | ExtractionOrigin;
      fileId?: number;
      search?: string;
    },
  ) {
    const conditions = [eq(actionTasks.userId, user.id)];
    if (filters.status !== 'ALL') {
      conditions.push(eq(actionTasks.status, filters.status));
    }
    if (filters.category !== 'ALL') {
      conditions.push(eq(actionTasks.category, filters.category));
    }
    if (filters.origin !== 'ALL') {
      conditions.push(eq(actionTasks.origin, filters.origin));
    }
    if (filters.fileId) {
      conditions.push(eq(actionTasks.fileId, filters.fileId));
    }

    const rows = await db
      .select()
      .from(actionTasks)
      .where(and(...conditions))
      .orderBy(asc(actionTasks.dueDate), desc(actionTasks.createdAt));

    const searchLower = filters.search?.trim().toLowerCase() ?? '';
    const filtered = searchLower
      ? rows.filter(
          (r) =>
            r.title.toLowerCase().includes(searchLower) ||
            r.description.toLowerCase().includes(searchLower) ||
            r.sourceFileName.toLowerCase().includes(searchLower),
        )
      : rows;

    const now = new Date();
    return filtered.map((t) => ({
      ...t,
      deadlineBucket: classifyDeadlineBucket(t.dueDate, t.status, now),
    }));
  }

  async updateTask(
    user: AppUser,
    taskId: number,
    input: {
      title?: string;
      description?: string;
      category?: ActionTaskCategory;
      status?: ActionTaskStatus;
      priority?: ActionTaskPriority;
      dueDate?: string | null;
      dueDateLabel?: string | null;
    },
  ) {
    const [existing] = await db
      .select()
      .from(actionTasks)
      .where(eq(actionTasks.id, taskId))
      .limit(1);

    if (!existing) throw new NotFoundError('Action task not found.');
    if (existing.userId !== user.id) {
      throw new ForbiddenError('You cannot modify another user task.');
    }

    let nextDueDate = existing.dueDate;
    let nextConfidence = existing.dateConfidence;
    let nextLabel = existing.dueDateLabel;

    if (input.dueDate !== undefined) {
      const parsedIso = parseSafeIsoDate(input.dueDate);
      if (input.dueDate && !parsedIso) {
        throw new ValidationError('Invalid due date format. Use YYYY-MM-DD or leave empty.');
      }
      nextDueDate = parsedIso ? new Date(parsedIso) : null;
      nextConfidence = parsedIso ? 'EXACT' : input.dueDateLabel?.trim() ? 'RELATIVE' : 'MISSING';
      nextLabel =
        input.dueDateLabel !== undefined
          ? input.dueDateLabel
          : parsedIso
            ? parsedIso.slice(0, 10)
            : null;
    } else if (input.dueDateLabel !== undefined) {
      nextLabel = input.dueDateLabel;
    }

    const nextStatus = input.status ?? existing.status;
    const completedAt =
      nextStatus === 'COMPLETED'
        ? existing.completedAt ?? new Date()
        : null;

    const [updated] = await db
      .update(actionTasks)
      .set({
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        category: input.category ?? existing.category,
        status: nextStatus,
        priority: input.priority ?? existing.priority,
        dueDate: nextDueDate,
        dueDateLabel: nextLabel,
        dateConfidence: nextConfidence,
        completedAt,
        updatedAt: new Date(),
      })
      .where(eq(actionTasks.id, taskId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'RADAR_TASK_UPDATED',
      resourceType: 'ACTION_TASK',
      resourceId: updated.id,
      resourceName: updated.title,
      outcome: 'ALLOWED',
      metadata: { status: updated.status, category: updated.category },
    });

    return {
      ...updated,
      deadlineBucket: classifyDeadlineBucket(updated.dueDate, updated.status),
    };
  }

  async deleteTask(user: AppUser, taskId: number) {
    const [existing] = await db
      .select()
      .from(actionTasks)
      .where(eq(actionTasks.id, taskId))
      .limit(1);

    if (!existing) throw new NotFoundError('Action task not found.');
    if (existing.userId !== user.id) {
      throw new ForbiddenError('You cannot delete another user task.');
    }

    await db.delete(actionTasks).where(eq(actionTasks.id, taskId));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'RADAR_TASK_DELETED',
      resourceType: 'ACTION_TASK',
      resourceId: existing.id,
      resourceName: existing.title,
      outcome: 'ALLOWED',
    });

    return { deleted: true };
  }

  /**
   * Persist Google Calendar sync reference returned by client-side Calendar API call.
   */
  async recordCalendarSync(
    user: AppUser,
    taskId: number,
    input: { eventId: string; htmlLink?: string | null },
  ) {
    const [existing] = await db
      .select()
      .from(actionTasks)
      .where(eq(actionTasks.id, taskId))
      .limit(1);

    if (!existing) throw new NotFoundError('Action task not found.');
    if (existing.userId !== user.id) {
      throw new ForbiddenError('You cannot sync another user task.');
    }

    const [updated] = await db
      .update(actionTasks)
      .set({
        calendarEventId: input.eventId,
        calendarHtmlLink: input.htmlLink ?? null,
        calendarSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(actionTasks.id, taskId))
      .returning();

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'RADAR_TASK_CALENDAR_SYNCED',
      resourceType: 'ACTION_TASK',
      resourceId: updated.id,
      resourceName: updated.title,
      outcome: 'EXECUTED',
      metadata: { eventId: input.eventId },
    });

    return {
      ...updated,
      deadlineBucket: classifyDeadlineBucket(updated.dueDate, updated.status),
    };
  }

  async getOverview(user: AppUser) {
    const tasks = await this.listTasks(user, {
      status: 'ALL',
      category: 'ALL',
      origin: 'ALL',
    });

    const recentScans = await db
      .select({
        id: radarScans.id,
        fileId: radarScans.fileId,
        fileName: radarScans.fileName,
        fileVersionId: radarScans.fileVersionId,
        summary: radarScans.summary,
        importantDates: radarScans.importantDates,
        meetings: radarScans.meetings,
        requirements: radarScans.requirements,
        candidateTasks: radarScans.candidateTasks,
        status: radarScans.status,
        model: radarScans.model,
        createdAt: radarScans.createdAt,
      })
      .from(radarScans)
      .where(eq(radarScans.userId, user.id))
      .orderBy(desc(radarScans.createdAt))
      .limit(20);

    const pendingTasks = tasks.filter((t) => t.status === 'PENDING');
    const completedTasks = tasks.filter((t) => t.status === 'COMPLETED');
    const overdueTasks = pendingTasks.filter((t) => t.deadlineBucket === 'OVERDUE');
    const dueSoonTasks = pendingTasks.filter((t) => t.deadlineBucket === 'DUE_SOON');
    const upcomingTasks = pendingTasks.filter(
      (t) => t.deadlineBucket === 'DUE_SOON' || t.deadlineBucket === 'UPCOMING',
    );
    const undatedTasks = pendingTasks.filter((t) => t.deadlineBucket === 'UNDATED');

    // Category distribution for dashboard chart
    const categories: ActionTaskCategory[] = [
      'TASK',
      'ASSIGNMENT',
      'DEADLINE',
      'MEETING',
      'REQUIREMENT',
    ];
    const categoryCounts = categories.map((cat) => ({
      category: cat,
      pending: pendingTasks.filter((t) => t.category === cat).length,
      completed: completedTasks.filter((t) => t.category === cat).length,
      total: tasks.filter((t) => t.category === cat).length,
    }));

    // Merge important dates from recent scans (real extracted discoveries only)
    const importantDates: Array<{
      id: string;
      fileId: number;
      fileName: string;
      date: string | null;
      dateLabel: string;
      confidence: DateConfidence;
      label: string;
      pageNumber: number | null;
      quote: string;
      origin: ExtractionOrigin;
    }> = [];
    const seenDates = new Set<string>();
    for (const scan of recentScans) {
      for (const d of scan.importantDates) {
        const key = `${scan.fileId}|${d.label.toLowerCase()}|${d.dateLabel.toLowerCase()}`;
        if (seenDates.has(key)) continue;
        seenDates.add(key);
        importantDates.push({
          id: key,
          fileId: scan.fileId,
          fileName: scan.fileName,
          ...d,
        });
      }
    }
    importantDates.sort((a, b) => {
      if (a.date && b.date) return a.date.localeCompare(b.date);
      if (a.date) return -1;
      if (b.date) return 1;
      return a.label.localeCompare(b.label);
    });

    // List all readable unencrypted supported files for the Analyze Document picker
    const readableIds = await aclService.listReadableFileIds(user);
    const readableFiles =
      readableIds.length > 0
        ? await db
            .select({
              id: files.id,
              name: files.name,
              mimeType: files.mimeType,
              sizeBytes: files.sizeBytes,
              isEncrypted: files.isEncrypted,
              updatedAt: files.updatedAt,
            })
            .from(files)
            .where(and(inArray(files.id, readableIds), eq(files.isTrashed, false)))
            .orderBy(desc(files.updatedAt))
        : [];

    const supportedFiles = readableFiles
      .filter((f) => !f.isEncrypted && isRadarSupportedFile(f.mimeType, f.name))
      .map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        isPdf: isPdfFile(f.mimeType, f.name),
        updatedAt: f.updatedAt,
      }));

    // Compute cross-document conflicts & overloaded deadline weeks
    const conflicts = detectRadarConflicts(tasks);
    const overloadWeeks = detectOverloadWeeks(tasks);

    // Compute per-scan diff against the immediately preceding scan of the same file
    const scanDiffById = new Map<string, ReturnType<typeof computeScanDiff>>();
    for (let i = 0; i < recentScans.length; i++) {
      const curr = recentScans[i];
      const prior = recentScans.slice(i + 1).find((s) => s.fileId === curr.fileId);
      if (prior) {
        scanDiffById.set(
          curr.id,
          computeScanDiff(prior, {
            fileVersionId: curr.fileVersionId,
            candidateTasks: curr.candidateTasks,
          }),
        );
      }
    }

    return {
      metrics: {
        totalTasks: tasks.length,
        upcomingCount: upcomingTasks.length,
        pendingCount: pendingTasks.length,
        completedCount: completedTasks.length,
        overdueCount: overdueTasks.length,
        dueSoonCount: dueSoonTasks.length,
        undatedCount: undatedTasks.length,
        upcomingDeadlinesCount: overdueTasks.length + dueSoonTasks.length + upcomingTasks.length,
        importantDatesCount: importantDates.length,
        scansCount: recentScans.length,
        factCount: tasks.filter((t) => t.origin === 'DOCUMENT_FACT').length,
        suggestionCount: tasks.filter((t) => t.origin === 'AI_SUGGESTION').length,
        conflictCount: conflicts.length,
        overloadWeekCount: overloadWeeks.length,
        calendarSyncedCount: tasks.filter((t) => Boolean(t.calendarEventId)).length,
      },
      categoryCounts,
      conflicts,
      overloadWeeks,
      upcomingTasks: [...overdueTasks, ...upcomingTasks].slice(0, 8),
      pendingTasks: pendingTasks.slice(0, 8),
      completedTasks: completedTasks.slice(0, 8),
      importantDates: importantDates.slice(0, 12),
      recentDiscoveries: recentScans.slice(0, 12).map((s) => ({
        id: s.id,
        fileId: s.fileId,
        fileName: s.fileName,
        summary: s.summary,
        status: s.status,
        tasksFound: s.candidateTasks.length,
        datesFound: s.importantDates.length,
        meetingsFound: s.meetings.length,
        requirementsFound: s.requirements.length,
        createdAt: s.createdAt,
        pendingCandidates: s.status === 'PREVIEW' ? s.candidateTasks : undefined,
        scanDiff: scanDiffById.get(s.id) ?? null,
        importantDates: s.importantDates,
        meetings: s.meetings,
        requirements: s.requirements,
      })),
      supportedFiles,
      tasks,
    };
  }
}

export const actionRadarService = new ActionRadarService();
