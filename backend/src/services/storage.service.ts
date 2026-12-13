import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';

/**
 * Object-storage abstraction with three interchangeable backends, chosen at runtime:
 *
 *   - **r2**    — Cloudflare R2 (S3-compatible). Used when R2_* env vars are set.
 *                 The right choice for production (durable, unlimited, off the DB).
 *   - **mongo** — file bytes stored in a MongoDB `FileBlob` collection (the DEFAULT
 *                 when R2 is not configured). Survives Render redeploys and needs no
 *                 extra service — ideal for a free demo. Bound by Mongo's 16 MB
 *                 per-document limit (see MONGO_MAX_BYTES) and the cluster's storage.
 *   - **local** — local filesystem (opt-in via STORAGE_DRIVER=local) for offline dev.
 *
 * A "key" is a logical path like `materials/<uuid>.pdf` or `certificates/<no>.pdf`.
 */

/** Stay safely under MongoDB's hard 16 MB BSON document limit. */
const MONGO_MAX_BYTES = 15 * 1024 * 1024;

export type StorageDriver = 'r2' | 'mongo' | 'local';
export function storageDriver(): StorageDriver {
  if (process.env.STORAGE_DRIVER === 'local') return 'local';
  if (process.env.STORAGE_DRIVER === 'mongo') return 'mongo';
  if (process.env.STORAGE_DRIVER === 'r2' && !env.r2.enabled) throw new Error('STORAGE_DRIVER=r2 requires R2 credentials.');
  if (env.r2.enabled) return 'r2';
  return 'mongo';
}
const driver = storageDriver;

/**
 * The largest file the active storage can keep, or null when only the upload limit applies.
 * MongoDB storage keeps a file in one document (15 MB); disk and R2 have no practical cap.
 * Checked when a resumable upload starts, so a multi-GB video is refused before its bytes
 * are sent rather than at the final save.
 */
export function storageMaxFileBytes(): number | null {
  return driver() === 'mongo' ? MONGO_MAX_BYTES : null;
}

export function isR2(): boolean {
  return env.r2.enabled;
}

let _client: S3Client | null = null;
function client(): S3Client {
  if (!_client) {
    _client = new S3Client({
      region: 'auto',
      endpoint: env.r2.endpoint,
      credentials: { accessKeyId: env.r2.accessKeyId, secretAccessKey: env.r2.secretAccessKey },
    });
  }
  return _client;
}

function localPath(key: string): string {
  return path.join(env.storage.root, ...key.split('/'));
}

/** Persist a buffer under `key`. */
export async function putBuffer(key: string, body: Buffer, contentType?: string): Promise<void> {
  switch (driver()) {
    case 'r2':
      await client().send(new PutObjectCommand({ Bucket: env.r2.bucket, Key: key, Body: body, ContentType: contentType }));
      return;
    case 'mongo': {
      if (body.length > MONGO_MAX_BYTES) {
        throw new Error(
          `File is too large for MongoDB storage (${(body.length / 1024 / 1024).toFixed(1)} MB > 15 MB limit). Use a smaller file or configure Cloudflare R2.`,
        );
      }
      await prisma.fileBlob.upsert({
        where: { key },
        update: { data: body, contentType: contentType ?? null, size: body.length },
        create: { key, data: body, contentType: contentType ?? null, size: body.length },
      });
      return;
    }
    default: {
      const p = localPath(key);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    }
  }
}

/** Files up to this size go to R2 in one PUT; larger ones are uploaded in parts. */
const R2_PART_BYTES = 16 * 1024 * 1024;
/** S3/R2 allow at most 10,000 parts, so very large files get proportionally bigger parts. */
const R2_MAX_PARTS = 10_000;

/**
 * Upload a file on disk to R2 without holding it in memory. A long training video can be
 * several GB: Node refuses to read a file over 2 GB into one Buffer, and a single PUT is
 * capped at 5 GB, so anything over one part is sent as a multipart upload, one part at a time.
 */
async function putFileToR2(key: string, sourcePath: string, contentType?: string): Promise<void> {
  const size = fs.statSync(sourcePath).size;
  if (size <= R2_PART_BYTES) {
    await client().send(new PutObjectCommand({
      Bucket: env.r2.bucket, Key: key, Body: fs.readFileSync(sourcePath), ContentType: contentType,
    }));
    return;
  }
  const partBytes = Math.max(R2_PART_BYTES, Math.ceil(size / R2_MAX_PARTS));
  const { UploadId } = await client().send(new CreateMultipartUploadCommand({ Bucket: env.r2.bucket, Key: key, ContentType: contentType }));
  if (!UploadId) throw new Error(`R2 did not start a multipart upload for ${key}`);
  const fd = fs.openSync(sourcePath, 'r');
  try {
    const parts: { ETag?: string; PartNumber: number }[] = [];
    const buffer = Buffer.alloc(partBytes);
    for (let offset = 0, partNumber = 1; offset < size; offset += partBytes, partNumber += 1) {
      const length = fs.readSync(fd, buffer, 0, Math.min(partBytes, size - offset), offset);
      // Each part is awaited before the buffer is refilled, so one buffer is enough.
      const { ETag } = await client().send(new UploadPartCommand({
        Bucket: env.r2.bucket, Key: key, UploadId, PartNumber: partNumber, Body: buffer.subarray(0, length), ContentLength: length,
      }));
      parts.push({ ETag, PartNumber: partNumber });
    }
    await client().send(new CompleteMultipartUploadCommand({ Bucket: env.r2.bucket, Key: key, UploadId, MultipartUpload: { Parts: parts } }));
  } catch (err) {
    await client().send(new AbortMultipartUploadCommand({ Bucket: env.r2.bucket, Key: key, UploadId })).catch(() => undefined);
    throw err;
  } finally {
    fs.closeSync(fd);
  }
}

/** Move a file already on disk (a multer temp file) into storage under `key`. */
export async function putFile(key: string, sourcePath: string, contentType?: string): Promise<void> {
  if (driver() === 'local') {
    const p = localPath(key);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    try {
      fs.renameSync(sourcePath, p);
    } catch (err) {
      // EXDEV: the multer temp dir and the storage dir are on DIFFERENT filesystems
      // (e.g. the container's own fs vs. a mounted Docker volume), so rename cannot
      // move across devices. Fall back to copy + delete, which works anywhere.
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        // Asynchronous, so copying a multi-GB video does not stall every other request.
        await fs.promises.copyFile(sourcePath, p);
        await fs.promises.unlink(sourcePath);
      } else {
        throw err;
      }
    }
    return;
  }
  try {
    if (driver() === 'r2') {
      await putFileToR2(key, sourcePath, contentType);
      return;
    }
    // Mongo keeps a file in one document: check the size before reading the file, so a
    // multi-GB video gets the clear limit message instead of a failed read.
    const size = fs.statSync(sourcePath).size;
    if (size > MONGO_MAX_BYTES) {
      throw new Error(
        `File is too large for MongoDB storage (${(size / 1024 / 1024).toFixed(1)} MB > 15 MB limit). Use a smaller file or configure Cloudflare R2.`,
      );
    }
    await putBuffer(key, fs.readFileSync(sourcePath), contentType);
  } finally {
    fs.unlink(sourcePath, () => undefined); // best-effort temp cleanup
  }
}

/** Read an object fully into a Buffer. */
export async function getBuffer(key: string): Promise<Buffer> {
  switch (driver()) {
    case 'r2': {
      const res = await client().send(new GetObjectCommand({ Bucket: env.r2.bucket, Key: key }));
      const bytes = await (res.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
      return Buffer.from(bytes);
    }
    case 'mongo': {
      const blob = await prisma.fileBlob.findUnique({ where: { key } });
      if (!blob) throw new Error(`File not found in storage: ${key}`);
      return Buffer.from(blob.data);
    }
    default:
      return fs.readFileSync(localPath(key));
  }
}

/** Stream an object (for download endpoints). */
export async function getStream(key: string): Promise<Readable> {
  switch (driver()) {
    case 'r2': {
      const res = await client().send(new GetObjectCommand({ Bucket: env.r2.bucket, Key: key }));
      return res.Body as Readable;
    }
    case 'mongo':
      return Readable.from(await getBuffer(key));
    default:
      return fs.createReadStream(localPath(key));
  }
}

/**
 * Mongo stores a file as one document, so a byte range still means reading the whole blob.
 * A player issues a new range request on every seek; keep the last few videos briefly so a
 * seek does not fetch the entire file from the database again.
 */
const RANGE_CACHE_MAX = 3;
const RANGE_CACHE_MS = 2 * 60 * 1000;
const rangeCache = new Map<string, { data: Buffer; at: number }>();
async function cachedMongoBlob(key: string): Promise<Buffer> {
  const now = Date.now();
  for (const [k, v] of rangeCache) if (now - v.at > RANGE_CACHE_MS) rangeCache.delete(k);
  const hit = rangeCache.get(key);
  if (hit) {
    rangeCache.delete(key);
    rangeCache.set(key, { data: hit.data, at: now });
    return hit.data;
  }
  const blob = await prisma.fileBlob.findUnique({ where: { key }, select: { data: true } });
  if (!blob) throw new Error(`File not found in storage: ${key}`);
  const data = Buffer.from(blob.data);
  rangeCache.set(key, { data, at: now });
  while (rangeCache.size > RANGE_CACHE_MAX) rangeCache.delete(rangeCache.keys().next().value as string);
  return data;
}

/** Size and partial reads for browser media requests. Local files are never buffered whole. */
export async function getObjectSize(key: string): Promise<number> {
  switch (driver()) {
    case 'r2': {
      const result = await client().send(new HeadObjectCommand({ Bucket: env.r2.bucket, Key: key }));
      if (result.ContentLength === undefined) throw new Error(`Missing object size: ${key}`);
      return result.ContentLength;
    }
    case 'mongo': {
      const blob = await prisma.fileBlob.findUnique({ where: { key }, select: { size: true } });
      if (!blob) throw new Error(`File not found in storage: ${key}`);
      return blob.size;
    }
    default:
      return fs.statSync(localPath(key)).size;
  }
}

export async function getRangeStream(key: string, start: number, end: number): Promise<Readable> {
  switch (driver()) {
    case 'r2': {
      const result = await client().send(new GetObjectCommand({
        Bucket: env.r2.bucket, Key: key, Range: `bytes=${start}-${end}`,
      }));
      if (!result.Body) throw new Error(`File not found in storage: ${key}`);
      return result.Body as Readable;
    }
    case 'mongo':
      return Readable.from((await cachedMongoBlob(key)).subarray(start, end + 1));
    default:
      return fs.createReadStream(localPath(key), { start, end });
  }
}

/** Copy an object to a new key (used when attaching a library file to a topic). */
export async function copyObject(srcKey: string, destKey: string): Promise<void> {
  switch (driver()) {
    case 'r2':
      await client().send(new CopyObjectCommand({ Bucket: env.r2.bucket, CopySource: `${env.r2.bucket}/${srcKey}`, Key: destKey }));
      return;
    case 'mongo': {
      const src = await prisma.fileBlob.findUnique({ where: { key: srcKey } });
      if (!src) throw new Error(`Source file not found in storage: ${srcKey}`);
      await prisma.fileBlob.upsert({
        where: { key: destKey },
        update: { data: src.data, contentType: src.contentType, size: src.size },
        create: { key: destKey, data: src.data, contentType: src.contentType, size: src.size },
      });
      return;
    }
    default: {
      const s = localPath(srcKey);
      const d = localPath(destKey);
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
}

export async function objectExists(key: string): Promise<boolean> {
  try {
    switch (driver()) {
      case 'r2':
        await client().send(new HeadObjectCommand({ Bucket: env.r2.bucket, Key: key }));
        return true;
      case 'mongo':
        return (await prisma.fileBlob.count({ where: { key } })) > 0;
      default:
        return fs.existsSync(localPath(key));
    }
  } catch {
    return false;
  }
}

/** Physical delete. GMP records are soft-deleted in the DB; this is for true cleanup only. */
export async function removeObject(key: string): Promise<void> {
  try {
    switch (driver()) {
      case 'r2':
        await client().send(new DeleteObjectCommand({ Bucket: env.r2.bucket, Key: key }));
        return;
      case 'mongo':
        await prisma.fileBlob.deleteMany({ where: { key } });
        return;
      default: {
        const p = localPath(key);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  } catch (e) {
    logger.warn(`storage.removeObject failed for "${key}": ${(e as Error).message}`);
  }
}

logger.info(
  `File storage backend: ${driver().toUpperCase()}${driver() === 'mongo' ? ' (files in MongoDB; ≤15 MB each — set R2_* for production)' : ''}.`,
);
