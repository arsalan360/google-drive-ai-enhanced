export interface ClientEncryptionMeta {
  alg: 'AES-GCM';
  iv: string;
  salt: string;
  iterations: number;
  originalMimeType: string;
  originalSize: number;
}

const PBKDF2_ITERATIONS = 210_000;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const view = buffer instanceof Uint8Array ? toArrayBuffer(buffer) : buffer;
  const digest = await crypto.subtle.digest('SHA-256', view);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypt file bytes in the browser using PBKDF2-SHA256 + AES-256-GCM.
 * Passphrase never leaves the client.
 */
export async function encryptBufferClientSide(
  plainBytes: Uint8Array,
  passphrase: string,
  originalMimeType: string,
): Promise<{ cipherBytes: Uint8Array; meta: ClientEncryptionMeta }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plainBytes),
  );

  return {
    cipherBytes: new Uint8Array(encrypted),
    meta: {
      alg: 'AES-GCM',
      iv: toBase64(iv),
      salt: toBase64(salt),
      iterations: PBKDF2_ITERATIONS,
      originalMimeType: originalMimeType || 'application/octet-stream',
      originalSize: plainBytes.byteLength,
    },
  };
}

/**
 * Decrypt AES-256-GCM ciphertext strictly in the browser using the user passphrase.
 */
export async function decryptBufferClientSide(
  cipherBytes: Uint8Array,
  passphrase: string,
  meta: ClientEncryptionMeta,
): Promise<Uint8Array> {
  const salt = fromBase64(meta.salt);
  const iv = fromBase64(meta.iv);
  const key = await deriveAesKey(passphrase, salt, meta.iterations);

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(cipherBytes),
  );
  return new Uint8Array(decrypted);
}
