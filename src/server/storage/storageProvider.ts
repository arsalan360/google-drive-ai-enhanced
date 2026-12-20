import fs from 'node:fs/promises';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ValidationError } from '../domain/errors.ts';

/**
 * Abstraction for object storage (Dependency Inversion Principle).
 * Implementations support MinIO / AWS S3 and path-confined local disk fallback.
 */
export interface IStorageProvider {
  readonly driver: 's3' | 'local';
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  objectExists(key: string): Promise<boolean>;
  getPresignedDownloadUrl?(key: string, fileName: string, expiresInSeconds?: number): Promise<string | null>;
}

/**
 * Ensure an object key is a safe relative path without traversal segments.
 */
function sanitizeStorageKey(key: string): string {
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new ValidationError('Invalid storage object key');
  }
  if (!/^[a-zA-Z0-9/_.-]+$/.test(normalized)) {
    throw new ValidationError('Storage object key contains disallowed characters');
  }
  return normalized;
}

export class LocalObjectStorage implements IStorageProvider {
  public readonly driver = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir = path.resolve(process.cwd(), 'storage-data')) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    const safeKey = sanitizeStorageKey(key);
    const resolved = path.resolve(this.baseDir, safeKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new ValidationError('Storage path escapes allowed directory');
    }
    return resolved;
  }

  async putObject(key: string, data: Buffer, _contentType: string): Promise<void> {
    const target = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }

  async getObject(key: string): Promise<Buffer> {
    const target = this.resolveSafePath(key);
    return fs.readFile(target);
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveSafePath(key);
    try {
      await fs.unlink(target);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async objectExists(key: string): Promise<boolean> {
    const target = this.resolveSafePath(key);
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }
}

export class S3ObjectStorage implements IStorageProvider {
  public readonly driver = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: {
    endpoint?: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  }) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint || undefined,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async putObject(key: string, data: Buffer, contentType: string): Promise<void> {
    const safeKey = sanitizeStorageKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: data,
        ContentType: contentType,
      }),
    );
  }

  async getObject(key: string): Promise<Buffer> {
    const safeKey = sanitizeStorageKey(key);
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
    );
    if (!response.Body) {
      throw new Error('Empty S3 object body');
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async deleteObject(key: string): Promise<void> {
    const safeKey = sanitizeStorageKey(key);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
    );
  }

  async objectExists(key: string): Promise<boolean> {
    const safeKey = sanitizeStorageKey(key);
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: safeKey,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  async getPresignedDownloadUrl(
    key: string,
    fileName: string,
    expiresInSeconds = 300,
  ): Promise<string | null> {
    const safeKey = sanitizeStorageKey(key);
    const safeDispositionName = fileName.replace(/["\\\r\n]/g, '_');
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
      ResponseContentDisposition: `attachment; filename="${safeDispositionName}"`,
    });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }
}

let cachedProvider: IStorageProvider | null = null;

export function getStorageProvider(): IStorageProvider {
  if (cachedProvider) return cachedProvider;

  const bucket = process.env['S3_BUCKET']?.trim();
  const accessKeyId = process.env['S3_ACCESS_KEY_ID']?.trim();
  const secretAccessKey = process.env['S3_SECRET_ACCESS_KEY']?.trim();

  if (bucket && accessKeyId && secretAccessKey) {
    cachedProvider = new S3ObjectStorage({
      endpoint: process.env['S3_ENDPOINT']?.trim(),
      region: process.env['S3_REGION']?.trim() || 'us-east-1',
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: process.env['S3_FORCE_PATH_STYLE'] !== 'false',
    });
  } else {
    cachedProvider = new LocalObjectStorage();
  }

  return cachedProvider;
}
