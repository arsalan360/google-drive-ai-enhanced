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
