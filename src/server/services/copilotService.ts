import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  aiProposals,
  files,
  fileVersions,
  folders,
  type CopilotActionType,
  type CopilotCitation,
} from '../../db/schema.ts';
import {
  ForbiddenError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '../domain/errors.ts';
import { getGeminiClient } from '../lib/gemini.ts';
import type { AppUser } from '../middleware/auth.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';
import { driveService } from './driveService.ts';

interface CopilotModelResponse {
  answer: string;
  citations: Array<{
    fileId: number;
    fileName: string;
    versionNumber: number;
    snippet: string;
  }>;
  proposedAction: {
    actionType: CopilotActionType;
    targetFileId: number | null;
    newName: string | null;
    targetFolderId: number | null;
    folderName: string | null;
    isStarred: boolean | null;
    summary: string;
    impactPreview: string;
  };
}

export class CopilotService {
  async query(user: AppUser, prompt: string, currentFolderId?: number | null) {
    // 1. Strict ACL filtering: only expose files the caller is allowed to read
    const readableFileIds = await aclService.listReadableFileIds(user);
    const accessibleFiles =
      readableFileIds.length > 0
        ? await db
            .select({
              id: files.id,
              name: files.name,
              folderId: files.folderId,
              mimeType: files.mimeType,
              sizeBytes: files.sizeBytes,
              isEncrypted: files.isEncrypted,
              isStarred: files.isStarred,
              currentVersionId: files.currentVersionId,
              textExcerpt: files.textExcerpt,
            })
            .from(files)
            .where(and(inArray(files.id, readableFileIds), eq(files.isTrashed, false)))
            .limit(40)
        : [];

    const versionMap = new Map<number, number>();
    if (accessibleFiles.length > 0) {
      const verIds = accessibleFiles
        .map((f) => f.currentVersionId)
        .filter((v): v is number => v !== null);
      if (verIds.length > 0) {
        const vers = await db
          .select({ id: fileVersions.id, versionNumber: fileVersions.versionNumber })
          .from(fileVersions)
          .where(inArray(fileVersions.id, verIds));
        for (const v of vers) versionMap.set(v.id, v.versionNumber);
      }
    }

    const userFolders = await db
      .select({ id: folders.id, name: folders.name, parentId: folders.parentId })
      .from(folders)
      .where(and(eq(folders.ownerId, user.id), eq(folders.isTrashed, false)))
      .limit(40);

    // Zero-knowledge policy: NEVER pass encrypted file contents to Gemini
    const contextDocs = accessibleFiles.map((f) => ({
      fileId: f.id,
      fileName: f.name,
      folderId: f.folderId,
      versionNumber: (f.currentVersionId && versionMap.get(f.currentVersionId)) || 1,
      mimeType: f.mimeType,
      isEncrypted: f.isEncrypted,
      isStarred: f.isStarred,
      excerpt: f.isEncrypted
        ? '[CLIENT-SIDE ENCRYPTED — CONTENT UNREADABLE BY AI COPILOT]'
        : (f.textExcerpt ?? '').slice(0, 1400),
    }));

    const ai = getGeminiClient();
    const systemInstruction = `You are VaultDrive's policy-gated AI File Copilot.
Rules:
1. Answer strictly using ONLY the ACL-filtered workspace context provided below.
2. Never invent file contents or cite files not present in the context.
3. For every factual claim about a file, include an entry in "citations" referencing the exact fileId, fileName, versionNumber, and a brief verbatim snippet.
4. Encrypted files contain zero-knowledge ciphertext; state clearly that you cannot read them.
5. If the user requests a mutation (rename file, move file, create folder, star/unstar file, or move file to trash), do NOT claim it has already happened. Instead populate "proposedAction" with the exact actionType, target IDs/names, a concise summary, and an impactPreview describing what will change upon user confirmation.
6. If the user is only asking a question (no mutation requested), set proposedAction.actionType to "NONE".
7. Viewer role (${user.role}) cannot execute mutations; if user.role === "VIEWER", always set actionType to "NONE" and politely explain why in "answer".`;

    const modelPayload = JSON.stringify({
      callerRole: user.role,
      currentFolderId: currentFolderId ?? null,
      folders: userFolders,
      accessibleFiles: contextDocs,
      userPrompt: prompt,
    });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: modelPayload,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            answer: { type: 'string' },
            citations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  fileId: { type: 'integer' },
                  fileName: { type: 'string' },
                  versionNumber: { type: 'integer' },
                  snippet: { type: 'string' },
                },
                required: ['fileId', 'fileName', 'versionNumber', 'snippet'],
              },
            },
            proposedAction: {
              type: 'object',
              properties: {
                actionType: {
                  type: 'string',
                  enum: ['RENAME_FILE', 'MOVE_FILE', 'CREATE_FOLDER', 'STAR_FILE', 'TRASH_FILE', 'NONE'],
                },
                targetFileId: { type: ['integer', 'null'] },
                newName: { type: ['string', 'null'] },
                targetFolderId: { type: ['integer', 'null'] },
                folderName: { type: ['string', 'null'] },
                isStarred: { type: ['boolean', 'null'] },
                summary: { type: 'string' },
                impactPreview: { type: 'string' },
              },
              required: ['actionType', 'summary', 'impactPreview'],
            },
          },
          required: ['answer', 'citations', 'proposedAction'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error('AI Copilot returned an empty response.');
    }

    const parsed = JSON.parse(rawText) as CopilotModelResponse;

    // Filter citations defensively so even a hallucinated fileId outside ACLs is stripped
    const allowedIdSet = new Set(accessibleFiles.map((f) => f.id));
    const safeCitations: CopilotCitation[] = (parsed.citations ?? []).filter((c) =>
      allowedIdSet.has(c.fileId),
    );

    const actionType = parsed.proposedAction?.actionType ?? 'NONE';
    let proposalRecord = null;

    if (actionType !== 'NONE' && user.role !== 'VIEWER') {
      const proposalId = crypto.randomUUID();
      const targetFileId = parsed.proposedAction.targetFileId ?? null;

      // Verify caller has write access to target file before even offering dry-run confirmation
      if (targetFileId !== null && actionType !== 'CREATE_FOLDER') {
        await aclService.requireFileAccess(targetFileId, user, 'WRITE');
      }

      const [saved] = await db
        .insert(aiProposals)
        .values({
          id: proposalId,
          userId: user.id,
          prompt,
          actionType,
          targetResourceType: actionType === 'CREATE_FOLDER' ? 'FOLDER' : 'FILE',
          targetResourceId: targetFileId,
          params: {
            newName: parsed.proposedAction.newName ?? null,
            targetFolderId: parsed.proposedAction.targetFolderId ?? null,
            folderName: parsed.proposedAction.folderName ?? null,
            isStarred: parsed.proposedAction.isStarred ?? null,
          },
          summary: parsed.proposedAction.summary,
          impactPreview: parsed.proposedAction.impactPreview,
          citations: safeCitations,
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        })
        .returning();

      proposalRecord = saved;
    }

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: proposalRecord ? 'AI_COPILOT_DRY_RUN_CREATED' : 'AI_COPILOT_QUERY',
      resourceType: 'AI_COPILOT',
      resourceId: null,
      resourceName: prompt.slice(0, 80),
      outcome: proposalRecord ? 'DRY_RUN' : 'ALLOWED',
      metadata: {
        accessibleFilesCount: accessibleFiles.length,
        encryptedExcludedCount: accessibleFiles.filter((f) => f.isEncrypted).length,
        citationsCount: safeCitations.length,
        proposedActionType: actionType,
        proposalId: proposalRecord?.id ?? null,
      },
    });

    return {
      answer: parsed.answer,
      citations: safeCitations,
      proposal: proposalRecord,
      policyContext: {
        accessibleFilesScanned: accessibleFiles.length,
        encryptedFilesExcluded: accessibleFiles.filter((f) => f.isEncrypted).length,
      },
    };
  }

  async confirmProposal(user: AppUser, proposalId: string) {
    const [proposal] = await db
      .select()
      .from(aiProposals)
      .where(eq(aiProposals.id, proposalId))
      .limit(1);

    if (!proposal) throw new NotFoundError('Proposal not found');
    if (proposal.userId !== user.id) {
      throw new ForbiddenError('Cannot execute another user proposal');
    }
    if (proposal.status !== 'PENDING') {
      throw new ValidationError(`Proposal is already ${proposal.status.toLowerCase()}`);
    }
    if (proposal.expiresAt <= new Date()) {
      await db
        .update(aiProposals)
        .set({ status: 'EXPIRED' })
        .where(eq(aiProposals.id, proposalId));
      throw new GoneError('Dry-run proposal has expired. Please run the query again.');
    }

    const params = proposal.params as {
      newName?: string | null;
      targetFolderId?: number | null;
      folderName?: string | null;
      isStarred?: boolean | null;
    };

    let executionResult: unknown = null;

    if (proposal.actionType === 'CREATE_FOLDER') {
      executionResult = await driveService.createFolder(user, {
        name: params.folderName || 'New Folder',
        parentId: params.targetFolderId ?? null,
      });
    } else if (proposal.actionType === 'RENAME_FILE' && proposal.targetResourceId) {
      if (!params.newName) throw new ValidationError('Missing new file name in proposal');
      executionResult = await driveService.updateFile(user, proposal.targetResourceId, {
        name: params.newName,
      });
    } else if (proposal.actionType === 'MOVE_FILE' && proposal.targetResourceId) {
      executionResult = await driveService.updateFile(user, proposal.targetResourceId, {
        folderId: params.targetFolderId ?? null,
      });
    } else if (proposal.actionType === 'STAR_FILE' && proposal.targetResourceId) {
      executionResult = await driveService.updateFile(user, proposal.targetResourceId, {
        isStarred: params.isStarred ?? true,
      });
    } else if (proposal.actionType === 'TRASH_FILE' && proposal.targetResourceId) {
      executionResult = await driveService.trashFile(user, proposal.targetResourceId);
    } else {
      throw new ValidationError('Unsupported proposal action');
    }

    await db
      .update(aiProposals)
      .set({ status: 'EXECUTED', executedAt: new Date() })
      .where(eq(aiProposals.id, proposalId));

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'AI_COPILOT_PROPOSAL_EXECUTED',
      resourceType: proposal.targetResourceType ?? 'AI_COPILOT',
      resourceId: proposal.targetResourceId,
      outcome: 'EXECUTED',
      metadata: {
        proposalId: proposal.id,
        actionType: proposal.actionType,
      },
    });

    return { executed: true, actionType: proposal.actionType, result: executionResult };
  }

  async cancelProposal(user: AppUser, proposalId: string) {
    const [proposal] = await db
      .select()
      .from(aiProposals)
      .where(eq(aiProposals.id, proposalId))
      .limit(1);
    if (!proposal) throw new NotFoundError('Proposal not found');
    if (proposal.userId !== user.id) {
      throw new ForbiddenError('Cannot cancel another user proposal');
    }

    await db
      .update(aiProposals)
      .set({ status: 'CANCELLED' })
      .where(eq(aiProposals.id, proposalId));

    return { cancelled: true };
  }

  async listRecentProposals(user: AppUser) {
    return db
      .select()
      .from(aiProposals)
      .where(eq(aiProposals.userId, user.id))
      .orderBy(desc(aiProposals.createdAt))
      .limit(15);
  }
}

export const copilotService = new CopilotService();
