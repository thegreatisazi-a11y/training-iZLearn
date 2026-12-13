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
import { storageDriver, storageMaxFileBytes } from './storage.service';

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
 *
 * The final call never consumes the staged bytes. It works on a hard link (or copy) of the
 * part file under STORAGE_TMP/resumable-handoff, and the part is deleted only once the
 * route has answered successfully — so a failed save (storage error, database error,
 * duplicate name) can be retried without sending the file again. The successful answer is
 * kept with the session, so a retried final call (say, after the connection dropped before
 * the answer arrived) gets that same answer instead of creating the material twice.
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
  /** Set once a final call succeeded: what that call answered, replayed to a retry of it. */
  saved?: { requestKey: string; status: number; body: unknown; savedAt: string };
  /**
   * The final call answered, but THIS file was refused (a bulk upload reports each file
   * separately). Its bytes are kept, so choosing the file again can retry it.
   */
  retryable?: boolean;
}

const sessionDir = () => path.join(env.storage.tmp, 'resumable');
const handoffDir = () => path.join(env.storage.tmp, 'resumable-handoff');
const metaPath = (id: string) => path.join(sessionDir(), `${id}.json`);
export const partPath = (id: string) => path.join(sessionDir(), `${id}.part`);
/** One piece at a time per session; a second concurrent writer would corrupt the file. */
const writing = new Set<string>();
/** Sessions whose final call is running. Neither written to, cancelled nor cleaned up. */
const finalizing = new Set<string>();

/** Is the session saved for good (not merely answered with this file refused)? */
const isSaved = (s: UploadSession) => !!s.saved && !s.retryable;

function save(session: UploadSession): void {
  fs.writeFileSync(metaPath(session.id), JSON.stringify(session));
}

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
  // A saved upload reports itself complete, so a browser that never saw the answer goes
  // straight to the final call and gets the saved answer replayed.
  const received = isSaved(session) ? session.size : bytesReceived(session.id);
  return {
    id: session.id, fileName: session.fileName, size: session.size, received,
    complete: received === session.size, chunkBytes: RESUMABLE_CHUNK_BYTES,
  };
}

/**
 * Discard sessions nobody has touched for a day (unfinished uploads, kept answers of saved
 * ones, and left-over hand-off files). A session receiving a piece or being saved is never
 * touched, whatever its age. Runs on a timer (startResumableCleanup) and on each new upload.
 */
export function removeStaleSessions(now = Date.now()): void {
  const lastTouched = (file: string) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  const dir = sessionDir();
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      const id = name.replace(/\.(json|part)$/, '');
      if (!ID.test(id) || writing.has(id) || finalizing.has(id)) continue;
      const touched = Math.max(lastTouched(metaPath(id)), lastTouched(partPath(id)));
      if (now - touched > RESUMABLE_STALE_MS) {
        fs.rmSync(metaPath(id), { force: true });
        fs.rmSync(partPath(id), { force: true });
      }
    }
  }
  const handoff = handoffDir();
  if (fs.existsSync(handoff)) {
    for (const name of fs.readdirSync(handoff)) {
      const id = name.split('.')[0];
      const file = path.join(handoff, name);
      if (finalizing.has(id)) continue;
      if (now - lastTouched(file) > RESUMABLE_STALE_MS) fs.rmSync(file, { force: true });
    }
  }
}

/** Sweep stale sessions every hour, so an abandoned upload is gone within about 25 hours. */
export const RESUMABLE_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export function startResumableCleanup(): NodeJS.Timeout {
  const sweep = () => {
    try { removeStaleSessions(); } catch { /* best effort; retried next hour */ }
  };
  sweep();
  const timer = setInterval(sweep, RESUMABLE_CLEANUP_INTERVAL_MS);
  timer.unref();
  return timer;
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
  const storageMax = storageMaxFileBytes();
  if (storageMax !== null && size > storageMax) {
    throw AppError.badRequest(
      `This file is ${(size / 1024 / 1024).toFixed(1)} MB, but this server's file storage (${storageDriver()}) holds files up to ${Math.floor(storageMax / 1024 / 1024)} MB. ` +
      'Ask your administrator to store files on the server disk (STORAGE_DRIVER=local) or in R2.',
    );
  }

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
  if (isSaved(session) || finalizing.has(id)) throw AppError.conflict('This upload is already complete.', status(session));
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
  if (finalizing.has(id)) throw AppError.conflict('This upload is being saved.');
  fs.rmSync(partPath(id), { force: true });
  fs.rmSync(metaPath(id), { force: true });
}

/** A second name for the part file, for the route to consume; the part itself stays. */
function handOff(id: string): string {
  ensureDir(handoffDir());
  const target = path.join(handoffDir(), `${id}.${randomUUID()}`);
  try {
    fs.linkSync(partPath(id), target); // same volume: instant, no extra space
  } catch {
    fs.copyFileSync(partPath(id), target); // a file system without hard links
  }
  return target;
}

export type FinalizeStart =
  | { replay: { status: number; body: unknown } }
  | { files: Express.Multer.File[]; requestKey: string };

/**
 * Begin the final call for `ids` on route `route` (which names the destination too, e.g. the
 * course). Either the stored answer of an earlier, successful identical call (replay), or
 * multer-shaped files pointing at hand-off copies.
 *
 * An answer is replayed only if it saved at least one of the files. When every file was
 * refused (storage down, say) nothing was saved, so the same batch is tried again instead
 * of being told the old failure forever.
 */
export function beginFinalize(userId: string, ids: string[], fieldname: string, route: string): FinalizeStart {
  const requestKey = `${route}|${[...ids].sort().join(',')}`;
  const sessions = ids.map((id) => load(userId, id));
  for (const s of sessions) {
    if (writing.has(s.id)) throw AppError.conflict('This upload is still receiving a piece.');
    if (finalizing.has(s.id)) throw AppError.conflict(`"${s.fileName}" is already being saved. Try again in a moment.`);
  }
  const saved = sessions.filter((s) => s.saved);
  if (saved.length === sessions.length && saved.every((s) => s.saved!.requestKey === requestKey) && saved.some(isSaved)) {
    return { replay: { status: saved[0].saved!.status, body: saved[0].saved!.body } };
  }
  const done = sessions.find(isSaved);
  if (done) throw AppError.conflict(`"${done.fileName}" has already been saved. Refresh the page to see it.`);
  for (const s of sessions) {
    const received = bytesReceived(s.id);
    if (received !== s.size) {
      throw AppError.badRequest(`The upload of "${s.fileName}" is not finished (${received} of ${s.size} bytes received).`);
    }
  }
  sessions.forEach((s) => finalizing.add(s.id));
  try {
    const files = sessions.map((s) => ({
      fieldname, originalname: s.fileName, encoding: '7bit', mimetype: s.mimeType, size: s.size,
      destination: handoffDir(), filename: s.storedName, path: handOff(s.id),
    }) as Express.Multer.File);
    return { files, requestKey };
  } catch (err) {
    sessions.forEach((s) => finalizing.delete(s.id));
    throw err;
  }
}

/**
 * The route has answered. On success the staged bytes are deleted and the answer is kept for
 * a retry, except for files the answer reports as refused, which stay ready to try again. On
 * failure everything is kept. Hand-off copies the route did not consume are removed either way.
 */
export function finishFinalize(
  ids: string[], files: Express.Multer.File[], requestKey: string, statusCode: number, body: unknown, refusedNames: Set<string>,
): void {
  for (const f of files) fs.rmSync(f.path, { force: true });
  for (const id of ids) {
    try {
      if (statusCode < 400) {
        const session = JSON.parse(fs.readFileSync(metaPath(id), 'utf8')) as UploadSession;
        const refused = refusedNames.has(session.fileName);
        session.saved = { requestKey, status: statusCode, body, savedAt: new Date().toISOString() };
        session.retryable = refused || undefined;
        save(session);
        if (!refused) fs.rmSync(partPath(id), { force: true });
      }
    } catch { /* the session expired meanwhile; nothing left to keep */ }
    finalizing.delete(id);
  }
}

/** Test hook: whether a session is being saved. */
export const isFinalizing = (id: string) => finalizing.has(id);
