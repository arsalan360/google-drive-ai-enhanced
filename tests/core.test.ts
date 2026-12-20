import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  computeSha256,
  computeSimHash,
  computeSimilarityPercent,
  generateShareToken,
  sanitizeFileName,
} from '../src/server/domain/similarity.ts';
import {
  canManageShares,
  canRead,
  canWrite,
  evaluateEffectiveAccess,
} from '../src/server/services/aclService.ts';
import { LocalObjectStorage } from '../src/server/storage/storageProvider.ts';
import {
  createShareLinkSchema,
  initUploadSchema,
} from '../src/server/domain/validation.ts';
import {
  passesLuhnCheck,
  redactSensitiveContent,
  scanSensitiveContent,
  shannonEntropy,
} from '../src/server/domain/securityScanner.ts';
import {
  computeAuditEntryHash,
  GENESIS_HASH,
} from '../src/server/services/auditService.ts';
import {
  classifyDeadlineBucket,
  computeScanDiff,
  computeTaskDedupFingerprint,
  detectOverloadWeeks,
  detectRadarConflicts,
  isPdfFile,
  isRadarSupportedFile,
  parseSafeIsoDate,
  sanitizeModelExtraction,
  taskTitleSimilarity,
} from '../src/server/domain/radarHelpers.ts';
import {
  buildCsvExport,
  buildIcsCalendar,
  buildMarkdownChecklist,
} from '../src/lib/radarExport.ts';

test('SHA-256 checksum matches deterministic digest', () => {
  const digest = computeSha256('vaultdrive-integrity-check');
  assert.equal(digest.length, 64);
  assert.equal(digest, computeSha256('vaultdrive-integrity-check'));
  assert.notEqual(digest, computeSha256('vaultdrive-integrity-tampered'));
});

test('SimHash detects near-duplicate documents vs unrelated text', () => {
  const docA =
    'VaultDrive enforces strict service layer ACL checks, SHA-256 deduplication, and expiring view-capped capability links with unified version diffs.';
  const docB =
    'VaultDrive enforces strict service layer ACL checks, SHA-256 deduplication, and expiring view-capped capability links with unified text diffs.';
  const docC =
    'Fresh sourdough bread requires flour, water, salt, slow cold fermentation, and baking inside a preheated cast iron Dutch oven.';

  const hashA = computeSimHash(docA);
  const hashB = computeSimHash(docB);
  const hashC = computeSimHash(docC);
  assert.ok(hashA && hashB && hashC);

  const simAB = computeSimilarityPercent(hashA, hashB);
  const simAC = computeSimilarityPercent(hashA, hashC);
  assert.ok(simAB >= 72, `Expected near-duplicate similarity >= 72%, got ${simAB}%`);
  assert.ok(simAC < 72, `Expected unrelated similarity < 72%, got ${simAC}%`);
});

test('Capability share tokens are hashed uniquely and never match raw token', () => {
  const a = generateShareToken();
  const b = generateShareToken();
  assert.notEqual(a.token, b.token);
  assert.notEqual(a.tokenHash, a.token);
  assert.equal(a.tokenHash, computeSha256(a.token));
});

test('sanitizeFileName removes path traversal and control characters', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), '.._.._etc_passwd'.replace(/^\.+/, ''));
  assert.equal(sanitizeFileName('  report\x00.pdf  '), 'report.pdf');
});

test('ACL evaluator enforces owner, admin, direct share, inherited share, and viewer cap', () => {
  // Owner always has full access
  const owner = evaluateEffectiveAccess({ actorRole: 'EDITOR', actorId: 1, ownerId: 1 });
  assert.equal(owner, 'OWNER');
  assert.equal(canManageShares(owner), true);

  // Admin has access regardless of ownership
  const admin = evaluateEffectiveAccess({ actorRole: 'ADMIN', actorId: 2, ownerId: 1 });
  assert.equal(admin, 'ADMIN');
  assert.equal(canWrite(admin), true);

  // Unshared user is denied
  const stranger = evaluateEffectiveAccess({ actorRole: 'EDITOR', actorId: 3, ownerId: 1 });
  assert.equal(stranger, 'NONE');
  assert.equal(canRead(stranger), false);

  // Direct viewer share allows read only
  const viewer = evaluateEffectiveAccess({
    actorRole: 'EDITOR',
    actorId: 4,
    ownerId: 1,
    directShare: 'VIEWER',
  });
  assert.equal(viewer, 'VIEWER');
  assert.equal(canRead(viewer), true);
  assert.equal(canWrite(viewer), false);

  // Inherited folder editor share grants write to EDITOR role
  const editor = evaluateEffectiveAccess({
    actorRole: 'EDITOR',
    actorId: 5,
    ownerId: 1,
    inheritedFolderShare: 'EDITOR',
  });
  assert.equal(editor, 'EDITOR');
  assert.equal(canWrite(editor), true);
  assert.equal(canManageShares(editor), false);

  // Global VIEWER role caps even an EDITOR share down to VIEWER
  const capped = evaluateEffectiveAccess({
    actorRole: 'VIEWER',
    actorId: 6,
    ownerId: 1,
    directShare: 'EDITOR',
  });
  assert.equal(capped, 'VIEWER');
  assert.equal(canWrite(capped), false);
});

test('LocalObjectStorage confines object keys and rejects path traversal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vaultdrive-test-'));
  try {
    const store = new LocalObjectStorage(tmpDir);
    const data = Buffer.from('hello-storage-test', 'utf8');
    await store.putObject('blobs/ab/abcdef1234', data, 'text/plain');
    assert.equal(await store.objectExists('blobs/ab/abcdef1234'), true);
    const readBack = await store.getObject('blobs/ab/abcdef1234');
    assert.deepEqual(readBack, data);
    await store.deleteObject('blobs/ab/abcdef1234');
    assert.equal(await store.objectExists('blobs/ab/abcdef1234'), false);

    await assert.rejects(
      () => store.putObject('../escape.txt', data, 'text/plain'),
      /Invalid storage object key/,
    );
    await assert.rejects(
      () => store.getObject('../../etc/passwd'),
      /Invalid storage object key/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Zod validation schemas enforce strict upload and share-link constraints', () => {
  assert.throws(() =>
    initUploadSchema.parse({
      idempotencyKey: 'short',
      fileName: 'a.txt',
      totalSize: 100,
    }),
  );

  assert.throws(() =>
    initUploadSchema.parse({
      idempotencyKey: 'valid-idempotency-key-123',
      fileName: 'a.txt',
      totalSize: 100,
      expectedSha256: 'not-a-valid-hex-digest',
    }),
  );

  const validLink = createShareLinkSchema.parse({
    resourceType: 'FILE',
    resourceId: 42,
    expiresInHours: 12,
    maxViews: 3,
    allowDownload: true,
  });
  assert.equal(validLink.maxViews, 3);
});

test('Luhn check and Shannon entropy validate cards and high-entropy secrets', () => {
  assert.equal(passesLuhnCheck('4111 1111 1111 1111'), true);
  assert.equal(passesLuhnCheck('4111 1111 1111 1112'), false);
  assert.equal(passesLuhnCheck('1111 1111 1111 1111'), false);
  assert.equal(passesLuhnCheck('12345'), false);

  assert.ok(shannonEntropy('aB9$kLm2#pQ7!zX4@wR8&tY5') > 3.6);
  assert.ok(shannonEntropy('aaaaaaaaaaaaaaaaaaaaaaaa') < 0.5);
});

test('scanSensitiveContent detects secrets/PII and redactSensitiveContent cleans text to CLEAN', () => {
  const sample = [
    'api_key = "aB9$kLm2#pQ7!zX4@wR8&tY5"',
    'token: sk-1234567890abcdefghij1234',
    'jwt: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'card: 4111 1111 1111 1111',
    'ssn: 123-45-6789',
    'contact: alice@example.com',
    '-----BEGIN RSA PRIVATE KEY-----',
  ].join('\n');

  const scan = scanSensitiveContent(sample);
  assert.equal(scan.riskLevel, 'CRITICAL');
  const kinds = new Set(scan.findings.map((f) => f.kind));
  assert.ok(kinds.has('PRIVATE_KEY'));
  assert.ok(kinds.has('API_KEY'));
  assert.ok(kinds.has('JWT'));
  assert.ok(kinds.has('CREDIT_CARD'));
  assert.ok(kinds.has('SSN'));
  assert.ok(kinds.has('EMAIL'));
  assert.ok(kinds.has('HIGH_ENTROPY'));

  const { redactedText, replacementsCount } = redactSensitiveContent(sample);
  assert.ok(replacementsCount >= 7);
  assert.ok(!redactedText.includes('alice@example.com'));
  assert.ok(!redactedText.includes('4111 1111 1111 1111'));
  assert.ok(!redactedText.includes('123-45-6789'));

  const rescan = scanSensitiveContent(redactedText);
  assert.equal(rescan.riskLevel, 'CLEAN');
  assert.equal(rescan.findings.length, 0);
});

test('computeAuditEntryHash chains deterministically and detects tampering', () => {
  const h1 = computeAuditEntryHash({
    prevHash: GENESIS_HASH,
    actorEmail: 'owner@example.com',
    action: 'FILE_UPLOADED',
    resourceType: 'FILE',
    resourceId: 1,
    resourceName: 'spec.md',
    outcome: 'ALLOWED',
  });
  const h2 = computeAuditEntryHash({
    prevHash: h1,
    actorEmail: 'owner@example.com',
    action: 'FILE_SHARED',
    resourceType: 'FILE',
    resourceId: 1,
    resourceName: 'spec.md',
    outcome: 'ALLOWED',
  });
  const tamperedH1 = computeAuditEntryHash({
    prevHash: GENESIS_HASH,
    actorEmail: 'attacker@example.com',
    action: 'FILE_UPLOADED',
    resourceType: 'FILE',
    resourceId: 1,
    resourceName: 'spec.md',
    outcome: 'ALLOWED',
  });

  assert.equal(h1.length, 64);
  assert.equal(h2.length, 64);
  assert.notEqual(h1, h2);
  assert.notEqual(h1, tamperedH1);

  const recomputedH2WithTampered = computeAuditEntryHash({
    prevHash: tamperedH1,
    actorEmail: 'owner@example.com',
    action: 'FILE_SHARED',
    resourceType: 'FILE',
    resourceId: 1,
    resourceName: 'spec.md',
    outcome: 'ALLOWED',
  });
  assert.notEqual(h2, recomputedH2WithTampered);
});

test('AI Action Radar file type helpers accept PDF and text documents and reject binaries', () => {
  assert.equal(isPdfFile('application/pdf', 'syllabus.pdf'), true);
  assert.equal(isPdfFile('application/octet-stream', 'REPORT.PDF'), true);
  assert.equal(isPdfFile('text/plain', 'notes.txt'), false);

  assert.equal(isRadarSupportedFile('application/pdf', 'spec.pdf'), true);
  assert.equal(isRadarSupportedFile('text/markdown', 'README.md'), true);
  assert.equal(isRadarSupportedFile('application/json', 'config.json'), true);
  assert.equal(isRadarSupportedFile('text/plain', 'tasks.txt'), true);
  assert.equal(isRadarSupportedFile('application/octet-stream', 'installer.exe'), false);
  assert.equal(isRadarSupportedFile('image/png', 'photo.png'), false);
});

test('parseSafeIsoDate validates strict dates and rejects impossible or vague strings', () => {
  assert.equal(parseSafeIsoDate('2026-05-14'), '2026-05-14T12:00:00.000Z');
  assert.equal(parseSafeIsoDate('2026-05-14T09:30:00Z'), '2026-05-14T09:30:00.000Z');
  assert.equal(parseSafeIsoDate('2026-02-31'), null);
  assert.equal(parseSafeIsoDate('next week'), null);
  assert.equal(parseSafeIsoDate('TBD'), null);
  assert.equal(parseSafeIsoDate(''), null);
  assert.equal(parseSafeIsoDate(null), null);
});

test('task dedup fingerprint and Jaccard similarity catch duplicates reliably', () => {
  const fpA = computeTaskDedupFingerprint({
    fileId: 7,
    title: 'Submit Final Report!',
    dueDateIso: '2026-05-20T12:00:00.000Z',
    sourcePageNumber: 2,
  });
  const fpB = computeTaskDedupFingerprint({
    fileId: 7,
    title: '  submit final report ',
    dueDateIso: '2026-05-20T23:59:59.000Z',
    sourcePageNumber: 4,
  });
  const fpDifferentFile = computeTaskDedupFingerprint({
    fileId: 8,
    title: 'Submit Final Report',
    dueDateIso: '2026-05-20T12:00:00.000Z',
    sourcePageNumber: 2,
  });

  assert.equal(fpA, fpB);
  assert.notEqual(fpA, fpDifferentFile);

  const nearSim = taskTitleSimilarity(
    'Submit final architecture report document',
    'Submit final architecture report',
  );
  const diffSim = taskTitleSimilarity(
    'Submit final architecture report',
    'Schedule dentist appointment tomorrow',
  );
  assert.ok(nearSim >= 0.8, `Expected near similarity >= 0.8, got ${nearSim}`);
  assert.ok(diffSim < 0.3, `Expected unrelated similarity < 0.3, got ${diffSim}`);
});

test('classifyDeadlineBucket groups completed, overdue, due soon, upcoming, and undated tasks', () => {
  const now = new Date('2026-05-10T10:00:00.000Z');
  assert.equal(classifyDeadlineBucket('2026-05-01T12:00:00.000Z', 'COMPLETED', now), 'COMPLETED');
  assert.equal(classifyDeadlineBucket('2026-05-09T12:00:00.000Z', 'PENDING', now), 'OVERDUE');
  assert.equal(classifyDeadlineBucket('2026-05-13T12:00:00.000Z', 'PENDING', now), 'DUE_SOON');
  assert.equal(classifyDeadlineBucket('2026-06-01T12:00:00.000Z', 'PENDING', now), 'UPCOMING');
  assert.equal(classifyDeadlineBucket(null, 'PENDING', now), 'UNDATED');
});

test('sanitizeModelExtraction enforces grounding, date hygiene, and deduplication', () => {
  const existingFp = computeTaskDedupFingerprint({
    fileId: 42,
    title: 'Submit project proposal',
    dueDateIso: '2026-05-15T12:00:00.000Z',
    sourcePageNumber: 1,
  });

  const result = sanitizeModelExtraction(
    {
      summary: 'Course syllabus summary.',
      tasks: [
        {
          title: 'Submit project proposal',
          category: 'ASSIGNMENT',
          priority: 'HIGH',
          dueDate: '2026-05-15',
          dateConfidence: 'EXACT',
          origin: 'DOCUMENT_FACT',
          sourcePageNumber: 1,
          sourceQuote: 'Project proposal is due on 2026-05-15.',
        },
        {
          // Duplicate within same batch
          title: 'submit project proposal!',
          category: 'ASSIGNMENT',
          priority: 'HIGH',
          dueDate: '2026-05-15',
          dateConfidence: 'EXACT',
          origin: 'DOCUMENT_FACT',
          sourcePageNumber: 2,
          sourceQuote: 'Reminder: project proposal due.',
        },
        {
          // Missing quote -> must coerce to AI_SUGGESTION; invalid date -> null + RELATIVE
          title: 'Prepare slide deck for demo',
          category: 'TASK',
          priority: 'MEDIUM',
          dueDate: 'next week',
          dueDateLabel: 'next week',
          dateConfidence: 'EXACT',
          origin: 'DOCUMENT_FACT',
          sourcePageNumber: 3,
          sourceQuote: '',
        },
        {
          // Missing quote and no date label -> MISSING
          title: 'Review peer feedback notes',
          category: 'UNKNOWN_CAT',
          priority: 'UNKNOWN_PRI',
          dueDate: '2026-02-31',
          dateConfidence: 'EXACT',
          origin: 'DOCUMENT_FACT',
          sourcePageNumber: 0,
          sourceQuote: null,
        },
      ],
      importantDates: [
        {
          date: '2026-05-30',
          label: 'Final Exam',
          pageNumber: 5,
          quote: 'Final Exam will be held on 2026-05-30.',
          origin: 'DOCUMENT_FACT',
        },
        {
          date: 'soon',
          label: 'Workshop',
          pageNumber: 2,
          quote: '',
          origin: 'DOCUMENT_FACT',
        },
      ],
    },
    {
      fileId: 42,
      existingTasks: [
        {
          id: 99,
          fileId: 42,
          title: 'Submit project proposal',
          dedupFingerprint: existingFp,
        },
      ],
    },
  );

  // Batch duplicate removed (4 -> 3 tasks)
  assert.equal(result.candidateTasks.length, 3);

  const [dup, rel, missing] = result.candidateTasks;
  assert.equal(dup.isDuplicate, true);
  assert.equal(dup.duplicateTaskId, 99);
  assert.equal(dup.origin, 'DOCUMENT_FACT');
  assert.equal(dup.dueDate, '2026-05-15T12:00:00.000Z');

  assert.equal(rel.origin, 'AI_SUGGESTION');
  assert.equal(rel.dueDate, null);
  assert.equal(rel.dateConfidence, 'RELATIVE');
  assert.equal(rel.dueDateLabel, 'next week');
  assert.equal(rel.sourcePageNumber, 3);

  assert.equal(missing.origin, 'AI_SUGGESTION');
  assert.equal(missing.category, 'TASK');
  assert.equal(missing.priority, 'MEDIUM');
  assert.equal(missing.dueDate, null);
  assert.equal(missing.dateConfidence, 'MISSING');
  assert.equal(missing.sourcePageNumber, null);

  assert.equal(result.importantDates.length, 2);
  assert.equal(result.importantDates[0].origin, 'DOCUMENT_FACT');
  assert.equal(result.importantDates[0].confidence, 'EXACT');
  assert.equal(result.importantDates[1].origin, 'AI_SUGGESTION');
  assert.equal(result.importantDates[1].date, null);
  assert.equal(result.importantDates[1].confidence, 'MISSING');
});

test('detectRadarConflicts spots differing dates for the same milestone across documents', () => {
  const conflicts = detectRadarConflicts([
    {
      id: 1,
      fileId: 10,
      sourceFileName: 'syllabus.pdf',
      sourcePageNumber: 2,
      title: 'Submit capstone architecture report',
      status: 'PENDING',
      priority: 'HIGH',
      category: 'ASSIGNMENT',
      dueDate: '2026-05-18T12:00:00.000Z',
    },
    {
      id: 2,
      fileId: 20,
      sourceFileName: 'instructor-email.txt',
      sourcePageNumber: 1,
      title: 'Capstone architecture report submission',
      status: 'PENDING',
      priority: 'HIGH',
      category: 'DEADLINE',
      dueDate: '2026-05-22T12:00:00.000Z',
    },
    {
      id: 3,
      fileId: 10,
      sourceFileName: 'syllabus.pdf',
      sourcePageNumber: 4,
      title: 'Team standup meeting',
      status: 'PENDING',
      priority: 'LOW',
      category: 'MEETING',
      dueDate: '2026-05-12T12:00:00.000Z',
    },
  ]);

  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].entries[0].sourceFileName, 'syllabus.pdf');
  assert.equal(conflicts[0].entries[1].sourceFileName, 'instructor-email.txt');
});

test('detectOverloadWeeks flags ISO weeks with >=3 tasks or >=2 high-priority deadlines', () => {
  const weeks = detectOverloadWeeks([
    {
      id: 1,
      fileId: 1,
      sourceFileName: 'a.pdf',
      sourcePageNumber: 1,
      title: 'Draft report',
      status: 'PENDING',
      priority: 'HIGH',
      category: 'TASK',
      dueDate: '2026-05-11T12:00:00.000Z',
    },
    {
      id: 2,
      fileId: 1,
      sourceFileName: 'a.pdf',
      sourcePageNumber: 2,
      title: 'Security audit submission',
      status: 'PENDING',
      priority: 'HIGH',
      category: 'DEADLINE',
      dueDate: '2026-05-14T12:00:00.000Z',
    },
    {
      id: 3,
      fileId: 2,
      sourceFileName: 'b.md',
      sourcePageNumber: 1,
      title: 'Low priority reading',
      status: 'PENDING',
      priority: 'LOW',
      category: 'TASK',
      dueDate: '2026-06-02T12:00:00.000Z',
    },
  ]);

  assert.equal(weeks.length, 1);
  assert.equal(weeks[0].weekStart, '2026-05-11');
  assert.equal(weeks[0].highPriorityCount, 2);
});

test('computeScanDiff identifies added, removed, moved, and unchanged tasks between versions', () => {
  const baseTask = {
    tempId: '1',
    description: '',
    category: 'ASSIGNMENT' as const,
    priority: 'HIGH' as const,
    dueDateLabel: null,
    dateConfidence: 'EXACT' as const,
    origin: 'DOCUMENT_FACT' as const,
    sourcePageNumber: 1,
    sourceQuote: 'quote',
    dedupFingerprint: 'fp',
    isDuplicate: false,
    duplicateTaskId: null,
  };

  const diff = computeScanDiff(
    {
      id: 'scan-1',
      createdAt: '2026-05-01T10:00:00.000Z',
      fileVersionId: 1,
      candidateTasks: [
        { ...baseTask, title: 'Submit proposal', dueDate: '2026-05-10T12:00:00.000Z' },
        { ...baseTask, tempId: '2', title: 'Old literature review', dueDate: '2026-05-12T12:00:00.000Z' },
        { ...baseTask, tempId: '3', title: 'Kickoff meeting', dueDate: '2026-05-05T12:00:00.000Z' },
      ],
    },
    {
      fileVersionId: 2,
      candidateTasks: [
        { ...baseTask, title: 'Submit proposal', dueDate: '2026-05-15T12:00:00.000Z' },
        { ...baseTask, tempId: '4', title: 'Final demo presentation', dueDate: '2026-05-25T12:00:00.000Z' },
        { ...baseTask, tempId: '3', title: 'Kickoff meeting', dueDate: '2026-05-05T12:00:00.000Z' },
      ],
    },
  );

  assert.equal(diff.isNewFileVersion, true);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.dateChanged.length, 1);
  assert.equal(diff.dateChanged[0].oldDueDate, '2026-05-10');
  assert.equal(diff.dateChanged[0].newDueDate, '2026-05-15');
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].title, 'Final demo presentation');
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0].title, 'Old literature review');
});

test('Action Radar exporters produce valid ICS, formula-safe CSV, and Markdown checklists', () => {
  const sample = [
    {
      id: 11,
      title: '=SUM(A1:A2) Report, final; v2',
      description: 'Upload PDF\nInclude appendix',
      category: 'ASSIGNMENT' as const,
      status: 'PENDING' as const,
      priority: 'HIGH' as const,
      dueDate: '2026-05-20T12:00:00.000Z',
      dueDateLabel: '2026-05-20',
      dateConfidence: 'EXACT' as const,
      origin: 'DOCUMENT_FACT' as const,
      sourceFileName: 'syllabus.pdf',
      sourcePageNumber: 3,
      sourceQuote: 'Due May 20.',
    },
    {
      id: 12,
      title: 'Undated review task',
      description: '',
      category: 'TASK' as const,
      status: 'COMPLETED' as const,
      priority: 'LOW' as const,
      dueDate: null,
      dueDateLabel: null,
      dateConfidence: 'MISSING' as const,
      origin: 'AI_SUGGESTION' as const,
      sourceFileName: 'notes.md',
      sourcePageNumber: 1,
      sourceQuote: null,
    },
  ];

  const ics = buildIcsCalendar(sample, new Date('2026-05-01T00:00:00.000Z'));
  assert.equal(ics.eventCount, 1);
  assert.ok(ics.content.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.content.includes('DTSTART;VALUE=DATE:20260520'));
  assert.ok(ics.content.includes('DTEND;VALUE=DATE:20260521'));
  assert.ok(ics.content.includes('\\, final\\; v2'));

  const csv = buildCsvExport(sample);
  assert.ok(csv.includes('"\'=SUM(A1:A2) Report, final; v2"'));

  const md = buildMarkdownChecklist(sample);
  assert.ok(md.includes('- [ ] **=SUM(A1:A2) Report, final; v2**'));
  assert.ok(md.includes('- [x] **Undated review task**'));
});
