import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { files, folders } from '../../db/schema.ts';
import { computeSimilarityPercent } from '../domain/similarity.ts';
import type { AppUser } from '../middleware/auth.ts';
import { aclService } from './aclService.ts';
import { auditService } from './auditService.ts';
import { driveService } from './driveService.ts';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'all', 'can', 'will', 'your', 'our',
  'into', 'using', 'used', 'via', 'file', 'files', 'data', 'only', 'also',
  'when', 'then', 'than', 'more', 'most', 'some', 'such', 'each', 'which',
  'true', 'false', 'null', 'const', 'return', 'export', 'import', 'type',
]);

function extractKeywords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  const counts = new Map<string, number>();
  for (const w of words) {
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  const top = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([w]) => w);
  return new Set(top);
}

export interface GraphNode {
  id: number;
  name: string;
  folderId: number | null;
  folderName: string;
  mimeType: string;
  sizeBytes: number;
  isEncrypted: boolean;
  riskLevel: string;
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

function classifyFileFolder(file: { name: string; mimeType: string; isEncrypted: boolean; textExcerpt: string | null }): {
  folderName: string;
  reason: string;
} {
  if (file.isEncrypted) {
    return {
      folderName: 'Encrypted Vault',
      reason: 'Client-side encrypted AES-256-GCM payload',
    };
  }
  const lowerName = file.name.toLowerCase();
  const sample = `${lowerName} ${(file.textExcerpt ?? '').toLowerCase()}`;

  if (/\.(json|yml|yaml|toml|env|ini|conf)$/.test(lowerName) || sample.includes('policy') || sample.includes('config')) {
    return {
      folderName: 'Policies & Configs',
      reason: 'Structured configuration or policy document',
    };
  }
  if (/\.(ts|tsx|js|jsx|py|java|sql|sh|go|rs)$/.test(lowerName)) {
    return {
      folderName: 'Source Code',
      reason: 'Source code module detected by file extension',
    };
  }
  if (file.mimeType.startsWith('image/') || /\.(png|jpg|jpeg|webp|svg|gif)$/.test(lowerName)) {
    return {
      folderName: 'Media Assets',
      reason: 'Visual media asset',
    };
  }
  if (
    sample.includes('architecture') ||
    sample.includes('specification') ||
    sample.includes('design') ||
    lowerName.endsWith('.md')
  ) {
    return {
      folderName: 'Architecture & Specs',
      reason: 'Technical specification or Markdown documentation',
    };
  }
  if (
    sample.includes('checklist') ||
    sample.includes('submission') ||
    sample.includes('assignment') ||
    sample.includes('report')
  ) {
    return {
      folderName: 'Course Deliverables',
      reason: 'Submission or project report keywords detected',
    };
  }
  if (sample.includes('invoice') || sample.includes('budget') || sample.includes('receipt') || sample.includes('expense')) {
    return {
      folderName: 'Finance & Records',
      reason: 'Financial record terminology detected',
    };
  }
  return {
    folderName: 'General Documents',
    reason: 'Default document grouping',
  };
}

class GraphService {
  async buildKnowledgeGraph(user: AppUser): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    const readableIds = await aclService.listReadableFileIds(user);
    if (readableIds.length === 0) {
      return { nodes: [], edges: [] };
    }

    const fileRows = await db
      .select({
        id: files.id,
        name: files.name,
        folderId: files.folderId,
        mimeType: files.mimeType,
        sizeBytes: files.sizeBytes,
        sha256: files.sha256,
        simhash: files.simhash,
        isEncrypted: files.isEncrypted,
        riskLevel: files.riskLevel,
        textExcerpt: files.textExcerpt,
      })
      .from(files)
      .where(and(inArray(files.id, readableIds), eq(files.isTrashed, false)));

    const folderRows = await db.select({ id: folders.id, name: folders.name }).from(folders);
    const folderMap = new Map(folderRows.map((f) => [f.id, f.name]));

    const keywordMap = new Map<number, Set<string>>();
    const nodes: GraphNode[] = fileRows.map((f) => {
      const kw = f.isEncrypted
        ? new Set<string>()
        : extractKeywords(`${f.name} ${f.textExcerpt ?? ''}`);
      keywordMap.set(f.id, kw);
      return {
        id: f.id,
        name: f.name,
        folderId: f.folderId,
        folderName: f.folderId ? (folderMap.get(f.folderId) ?? 'Folder') : 'My Drive',
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        isEncrypted: f.isEncrypted,
        riskLevel: f.riskLevel,
        keywords: Array.from(kw).slice(0, 6),
      };
    });

    const edges: GraphEdge[] = [];
    for (let i = 0; i < fileRows.length; i++) {
      for (let j = i + 1; j < fileRows.length; j++) {
        const a = fileRows[i];
        const b = fileRows[j];

        // 1. Exact SHA-256 duplicate link
        if (a.sha256 === b.sha256) {
          edges.push({
            source: a.id,
            target: b.id,
            kind: 'EXACT_DUP',
            weight: 1,
            label: 'Exact SHA-256 Match',
          });
          continue;
        }

        // 2. Near-duplicate SimHash similarity edge
        if (!a.isEncrypted && !b.isEncrypted && a.simhash && b.simhash) {
          const sim = computeSimilarityPercent(a.simhash, b.simhash);
          if (sim >= 65) {
            edges.push({
              source: a.id,
              target: b.id,
              kind: 'NEAR_DUP',
              weight: sim / 100,
              label: `${sim}% similar content`,
            });
            continue;
          }
        }

        // 3. Shared keyword overlap (concept similarity)
        const kwA = keywordMap.get(a.id) ?? new Set<string>();
        const kwB = keywordMap.get(b.id) ?? new Set<string>();
        const shared: string[] = [];
        for (const token of kwA) {
          if (kwB.has(token)) shared.push(token);
        }
        if (shared.length >= 2) {
          edges.push({
            source: a.id,
            target: b.id,
            kind: 'TOPIC',
            weight: Math.min(0.9, shared.length / 8),
            label: `Shared: ${shared.slice(0, 3).join(', ')}`,
          });
          continue;
        }

        // 4. Same folder structure link
        if (a.folderId !== null && a.folderId === b.folderId) {
          edges.push({
            source: a.id,
            target: b.id,
            kind: 'SAME_FOLDER',
            weight: 0.3,
            label: folderMap.get(a.folderId) ?? 'Same folder',
          });
        }
      }
    }

    return { nodes, edges };
  }

  async planOrganization(user: AppUser): Promise<{ moves: OrganizeMovePlan[]; scannedCount: number }> {
    const ownedFiles = await db
      .select({
        id: files.id,
        name: files.name,
        folderId: files.folderId,
        mimeType: files.mimeType,
        isEncrypted: files.isEncrypted,
        textExcerpt: files.textExcerpt,
      })
      .from(files)
      .where(and(eq(files.ownerId, user.id), eq(files.isTrashed, false)));

    const userFolders = await db
      .select({ id: folders.id, name: folders.name })
      .from(folders)
      .where(and(eq(folders.ownerId, user.id), eq(folders.isTrashed, false)));

    const folderMap = new Map(userFolders.map((f) => [f.id, f.name]));
    const moves: OrganizeMovePlan[] = [];

    for (const file of ownedFiles) {
      const currentFolderName = file.folderId
        ? (folderMap.get(file.folderId) ?? 'Root')
        : 'My Drive (Root)';
      const classification = classifyFileFolder(file);

      if (currentFolderName.toLowerCase() !== classification.folderName.toLowerCase()) {
        moves.push({
          fileId: file.id,
          fileName: file.name,
          currentFolderId: file.folderId,
          currentFolderName,
          suggestedFolderName: classification.folderName,
          reason: classification.reason,
        });
      }
    }

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SMART_ORGANIZE_PLAN_CREATED',
      resourceType: 'WORKSPACE',
      outcome: 'DRY_RUN',
      metadata: { scannedCount: ownedFiles.length, proposedMoves: moves.length },
    });

    return { moves, scannedCount: ownedFiles.length };
  }

  async applyOrganization(
    user: AppUser,
    moves: Array<{ fileId: number; suggestedFolderName: string }>,
  ) {
    const existingFolders = await db
      .select({ id: folders.id, name: folders.name })
      .from(folders)
      .where(and(eq(folders.ownerId, user.id), eq(folders.isTrashed, false)));

    const folderByLowerName = new Map(
      existingFolders.map((f) => [f.name.toLowerCase(), f.id]),
    );

    const executed: Array<{ fileId: number; folderName: string }> = [];

    for (const move of moves) {
      await aclService.requireFileAccess(move.fileId, user, 'WRITE');
      const key = move.suggestedFolderName.trim().toLowerCase();
      let destId = folderByLowerName.get(key);
      if (!destId) {
        const created = await driveService.createFolder(user, {
          name: move.suggestedFolderName.trim(),
          parentId: null,
        });
        destId = created.id;
        folderByLowerName.set(key, destId);
      }

      await driveService.updateFile(user, move.fileId, { folderId: destId });
      executed.push({ fileId: move.fileId, folderName: move.suggestedFolderName.trim() });
    }

    await auditService.record({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'SMART_ORGANIZE_APPLIED',
      resourceType: 'WORKSPACE',
      outcome: 'EXECUTED',
      metadata: { movedCount: executed.length },
    });

    return { movedCount: executed.length, executed };
  }
}

export const graphService = new GraphService();
