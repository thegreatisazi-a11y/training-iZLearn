import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { ALLOWED_MATERIAL_EXTENSIONS } from '@izlearn/shared';
import { env } from '../config/env';
import { AppError } from '../utils/response';
import { ensureDir, generateStoredName, getExtension, hasDangerousDoubleExtension } from '../utils/fileUtils';
import { getUploadLimitBytes, uploadLimitMessage } from './uploadPolicy.service';

/**
 * Resumable uploads for large training materials (multi-GB videos).
 *
 * The browser sends the file in pieces to a staging session. If the connection drops,
 * it asks how many bytes arrived and continues from there instead of starting again.
 * Once every byte is in, the browser calls the ordinary upload route (POST /materials,
 * /materials/bulk, /:id/replace, /instruction/replace) with `uploadId` instead of a file,
 * and the staged file goes through exactly the same permission check, validation,
 * storage and FILE_UPLOAD audit event as a direct upload. Staging records nothing in the
 * audit trail because nothing is stored as a material until that final call.
 *
 * Sessions live under STORAGE_TMP/resumable (on the storage volume in the server stack,
 * so they survive a restart): `<id>.json` holds the metadata, `<id>.part` the bytes so far.
 */

/** The browser's piece size. Large enough to stay well under the API rate limit. */
export const RESUMABLE_CHUNK_BYTES = 64 * 1024 * 1024;
/** Largest single piece the server accepts. */
export const RESUMABLE_MAX_CHUNK_BYTES = 128 * 1024 * 1024;
/** An unfinished upload untouched for this long is discarded. */
export const RESUMABLE_STALE_MS = 24 * 60 * 60 * 1000;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface UploadSession {
  id: string;
  userId: string;
  fileName: string;
  size: number;
  mimeType: string;
  /** The name the file will be stored under, chosen once so a retried "complete" is stable. */
  storedName: string;
  createdAt: string;
}

const sessionDir = () => path.join(env.storage.tmp, 'resumable');
const metaPath = (id: string) => path.join(sessionDir(), `${id}.json`);
export const partPath = (id: string) => path.join(sessionDir(), `${id}.part`);
/** One piece at a time per session; a second concurrent writer would corrupt the file. */
const writing = new Set<string>();

function bytesReceived(id: string): number {
  try { return fs.statSync(partPath(id)).size; } catch { return 0; }
}

function load(userId: string, id: string): UploadSession {
  if (!ID.test(id)) throw AppError.notFound('Upload not found.');
  let session: UploadSession;
  try { session = JSON.parse(fs.readFileSync(metaPath(id), 'utf8')) as UploadSession; }
  catch { throw AppError.notFound('Upload not found. It may have expired; start the upload again.'); }
  // Another user's upload is reported as missing, not as forbidden.
  if (session.userId !== userId) throw AppError.notFound('Upload not found.');
  return session;
}

function status(session: UploadSession) {
  const received = bytesReceived(session.id);
  return {
    id: session.id, fileName: session.fileName, size: session.size, received,
    complete: received === session.size, chunkBytes: RESUMABLE_CHUNK_BYTES,
  };
}

/** Discard unfinished uploads nobody has touched for a day, and any stray part files. */
export function removeStaleSessions(now = Date.now()): void {
  const dir = sessionDir();
  if (!fs.existsSync(dir)) return;
  const lastTouched = (file: string) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  for (const name of fs.readdirSync(dir)) {
    const id = name.replace(/\.(json|part)$/, '');
    if (!ID.test(id) || writing.has(id)) continue;
    const touched = Math.max(lastTouched(metaPath(id)), lastTouched(partPath(id)));
    if (now - touched > RESUMABLE_STALE_MS) {
      fs.rmSync(metaPath(id), { force: true });
      fs.rmSync(partPath(id), { force: true });
    }
  }
}

export async function startUpload(userId: string, input: { fileName?: unknown; size?: unknown; mimeType?: unknown }) {
  const fileName = typeof input.fileName === 'string' ? input.fileName.trim() : '';
  const size = Number(input.size);
  const mimeType = typeof input.mimeType === 'string' ? input.mimeType : '';
  if (!fileName || fileName.length > 255 || /[\\/]/.test(fileName)) throw AppError.badRequest('A valid file name is required.');
  if (!Number.isSafeInteger(size) || size <= 0) throw AppError.badRequest('A valid file size is required.');
  // Refuse up front what the final upload would refuse, before any bytes are sent.
  const ext = getExtension(fileName);
  if (!ext || !(ALLOWED_MATERIAL_EXTENSIONS as readonly string[]).includes(ext)) throw AppError.badRequest(`File type ".${ext}" is not permitted.`);
  if (hasDangerousDoubleExtension(fileName)) throw AppError.badRequest('File name contains a disallowed double extension.');
  const maxBytes = await getUploadLimitBytes();
  if (maxBytes > 0 && size > maxBytes) throw AppError.badRequest(uploadLimitMessage(maxBytes));

  removeStaleSessions();
  ensureDir(sessionDir());
  const session: UploadSession = {
    id: randomUUID(), userId, fileName, size, mimeType, storedName: generateStoredName(fileName), createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(partPath(session.id), '');
  fs.writeFileSync(metaPath(session.id), JSON.stringify(session));
  return status(session);
}

export function uploadStatus(userId: string, id: string) {
  return status(load(userId, id));
}

/** Stops the request body at `limit` bytes, so a piece can never run past what it declared. */
function capAt(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > limit) return done(AppError.badRequest('The piece is longer than its Content-Range.'));
      done(null, chunk);
    },
  });
}

/**
 * Append one piece. `Content-Range: bytes <start>-<end>/<total>`; `start` must equal the
 * bytes already received, so a piece is never written twice or out of order. If the
 * connection drops part-way, the bytes that did arrive are kept and the browser resumes
 * from `received`.
 */
export async function appendChunk(userId: string, id: string, contentRange: string | undefined, body: Readable) {
  const session = load(userId, id);
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((contentRange ?? '').trim());
  if (!match) throw AppError.badRequest('Content-Range "bytes <start>-<end>/<total>" is required.');
  const [start, end, total] = match.slice(1).map(Number);
  if (total !== session.size || end < start || end >= session.size) throw AppError.badRequest('Content-Range does not fit this upload.');
  if (end - start + 1 > RESUMABLE_MAX_CHUNK_BYTES) throw AppError.badRequest('The piece is too large.');
  if (writing.has(id)) throw AppError.conflict('This upload is already receiving a piece.', status(session));
  const received = bytesReceived(id);
  if (start !== received) throw AppError.conflict(`Expected the piece starting at byte ${received}.`, status(session));

  writing.add(id);
  try {
    await pipeline(body, capAt(end - start + 1), fs.createWriteStream(partPath(id), { flags: 'a' }));
  } finally {
    writing.delete(id);
  }
  return status(session);
}

export function cancelUpload(userId: string, id: string): void {
  load(userId, id);
  if (writing.has(id)) throw AppError.conflict('This upload is still receiving a piece.');
  fs.rmSync(partPath(id), { force: true });
  fs.rmSync(metaPath(id), { force: true });
}

/** The finished upload, shaped like the file multer would have produced for a direct upload. */
export function stagedFile(userId: string, id: string, fieldname: string): Express.Multer.File {
  const session = load(userId, id);
  if (writing.has(id)) throw AppError.conflict('This upload is still receiving a piece.');
  const received = bytesReceived(id);
  if (received !== session.size) {
    throw AppError.badRequest(`The upload of "${session.fileName}" is not finished (${received} of ${session.size} bytes received).`);
  }
  return {
    fieldname, originalname: session.fileName, encoding: '7bit', mimetype: session.mimeType, size: session.size,
    destination: sessionDir(), filename: session.storedName, path: partPath(id),
  } as Express.Multer.File;
}

/** After the final call: once the bytes have been moved into storage, forget the session. */
export function releaseIfStored(id: string): void {
  if (ID.test(id) && !fs.existsSync(partPath(id))) fs.rmSync(metaPath(id), { force: true });
}
