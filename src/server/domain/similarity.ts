import crypto from 'node:crypto';

/**
 * Compute lowercase hex SHA-256 digest of a Buffer or UTF-8 string.
 */
export function computeSha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Generate a cryptographically random URL-safe capability token and its SHA-256 hash.
 * Only the hash is stored in PostgreSQL so a DB dump cannot reveal live share links.
 */
export function generateShareToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = computeSha256(token);
  return { token, tokenHash };
}

/**
 * Tokenize plain text into normalized lowercase alphanumeric shingles (3-grams + words)
 * suitable for near-duplicate detection via 64-bit SimHash.
 */
function extractFeatures(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  const words = normalized.split(' ').filter((w) => w.length >= 2);
  const features: string[] = [];
  for (let i = 0; i < words.length; i++) {
    features.push(words[i]);
    if (i + 1 < words.length) {
      features.push(`${words[i]} ${words[i + 1]}`);
    }
  }
  return features;
}

/**
 * Compute a 64-bit SimHash fingerprint (returned as 16-char lowercase hex string)
 * for near-duplicate similarity checks on text-like files.
 * Returns null if the text has too few tokens to produce a reliable fingerprint.
 */
export function computeSimHash(text: string): string | null {
  const features = extractFeatures(text);
  if (features.length < 4) return null;

  const weights = new Int32Array(64);
  for (const feature of features) {
    const hash = crypto.createHash('sha256').update(feature).digest();
    for (let byteIdx = 0; byteIdx < 8; byteIdx++) {
      const byteVal = hash[byteIdx];
      for (let bitIdx = 0; bitIdx < 8; bitIdx++) {
        const bitPos = byteIdx * 8 + bitIdx;
        if ((byteVal & (1 << bitIdx)) !== 0) {
          weights[bitPos] += 1;
        } else {
          weights[bitPos] -= 1;
        }
      }
    }
  }

  const out = Buffer.alloc(8);
  for (let bitPos = 0; bitPos < 64; bitPos++) {
    if (weights[bitPos] >= 0) {
      const byteIdx = Math.floor(bitPos / 8);
      const bitIdx = bitPos % 8;
      out[byteIdx] |= 1 << bitIdx;
    }
  }
  return out.toString('hex');
}

/**
 * Compute Hamming distance between two 16-char hex SimHash strings (0..64).
 */
export function hammingDistanceHex(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/i.test(a) || !/^[0-9a-f]{16}$/i.test(b)) {
    return 64;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  let distance = 0;
  for (let i = 0; i < 8; i++) {
    let x = bufA[i] ^ bufB[i];
    while (x !== 0) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

/**
 * Convert Hamming distance into normalized similarity percentage (0..100).
 */
export function computeSimilarityPercent(hashA: string, hashB: string): number {
  const distance = hammingDistanceHex(hashA, hashB);
  return Math.round(((64 - distance) / 64) * 100);
}

/**
 * Detect whether a MIME type + filename represents readable text safe for excerpting,
 * SimHash indexing, diffs, and AI citations.
 */
export function isTextMimeType(mimeType: string, fileName: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.startsWith('text/')) return true;
  if (
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'application/typescript' ||
    lowerMime === 'application/x-yaml'
  ) {
    return true;
  }
  return /\.(txt|md|markdown|csv|json|ts|tsx|js|jsx|py|java|sql|yml|yaml|xml|html|css|log|env|sh)$/i.test(
    fileName,
  );
}

/**
 * Strip path traversal tokens and control characters from a user-supplied filename.
 */
export function sanitizeFileName(raw: string): string {
  const base = raw.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const safe = base.replace(/^\.+/, '').slice(0, 180);
  return safe || 'untitled';
}

/**
 * Verify that a URL or href does not use unsafe schemes (javascript:, data:, vbscript:).
 */
export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
