import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resumable-'));
let limitBytes = 0;
jest.mock('../config/env', () => ({ env: { storage: { tmp } } }));
let storageMax: number | null = null;
jest.mock('../services/storage.service', () => ({ storageMaxFileBytes: () => storageMax, storageDriver: () => 'mongo' }));
jest.mock('../services/uploadPolicy.service', () => ({
  getUploadLimitBytes: async () => limitBytes,
  uploadLimitMessage: (b: number) => `File exceeds the maximum size of ${b} bytes.`,
}));

import {
  appendChunk, cancelUpload, isFinalizing, removeStaleSessions, RESUMABLE_STALE_MS, partPath, startResumableCleanup, startUpload, uploadStatus,
} from '../services/resumableUpload.service';
import { attachStagedUploads } from '../middlewares/stagedUpload.middleware';

const bytes = Buffer.from('0123456789abcdefghij'); // 20 bytes
const piece = (from: number, to: number) => Readable.from([bytes.subarray(from, to + 1)]);
const range = (from: number, to: number) => `bytes ${from}-${to}/${bytes.length}`;

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A finished upload of `bytes`. */
async function finished(fileName: string): Promise<string> {
  const s = await startUpload('u1', { fileName, size: bytes.length, mimeType: 'video/mp4' });
  await appendChunk('u1', s.id, range(0, 19), piece(0, 19));
  return s.id;
}

/** Run the final-call middleware as a route would; `answer` is the route's response. */
async function finalize(body: Record<string, unknown>, route = 'POST /api/materials', field: 'file' | 'files' = 'file') {
  const [method, url] = route.split(' ');
  const req: any = { user: { id: 'u1' }, body, method, baseUrl: url, path: '' };
  let sent: { status: number; body: unknown } | undefined;
  let answered = () => {};
  const res: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(b: unknown) { sent = { status: this.statusCode, body: b }; answered(); return this; },
  };
  let reachedRoute = false;
  // Settles when the middleware passes on to the route, refuses (next(err)), or answers itself (a replay).
  await new Promise<void>((resolve, reject) => {
    answered = resolve;
    attachStagedUploads(field)(req, res, (err?: unknown) => { if (err) reject(err); else { reachedRoute = true; resolve(); } });
  });
  answered = () => {};
  return {
    req, reachedRoute, get sent() { return sent; },
    answer: (status: number, b: unknown) => res.status(status).json(b),
  };
}
beforeEach(() => { limitBytes = 0; storageMax = null; });

describe('resumable material uploads', () => {
  it('assembles a file from pieces and resumes from what arrived', async () => {
    const s = await startUpload('u1', { fileName: 'Training video.mp4', size: bytes.length, mimeType: 'video/mp4' });
    expect(s.received).toBe(0);
    expect((await appendChunk('u1', s.id, range(0, 7), piece(0, 7))).received).toBe(8);
    // The browser lost the response and resends piece 1: refused, and told where to continue.
    await expect(appendChunk('u1', s.id, range(0, 7), piece(0, 7))).rejects.toMatchObject({ statusCode: 409 });
    expect(uploadStatus('u1', s.id)).toMatchObject({ received: 8, complete: false });
    const done = await appendChunk('u1', s.id, range(8, 19), piece(8, 19));
    expect(done).toMatchObject({ received: 20, complete: true });
    expect(fs.readFileSync(partPath(s.id)).equals(bytes)).toBe(true);
  });

  it('keeps the bytes of a piece cut off part-way, so the next piece continues after them', async () => {
    const s = await startUpload('u1', { fileName: 'cut.mp4', size: bytes.length, mimeType: 'video/mp4' });
    // 5 bytes arrive and reach the disk, then the connection drops.
    let sent = false;
    const dropped = new Readable({
      read() {
        if (!sent) { sent = true; this.push(bytes.subarray(0, 5)); return; }
        setTimeout(() => this.destroy(new Error('aborted')), 50);
      },
    });
    await expect(appendChunk('u1', s.id, range(0, 9), dropped)).rejects.toThrow('aborted');
    const { received } = uploadStatus('u1', s.id);
    expect(received).toBe(5);
    await appendChunk('u1', s.id, range(5, 19), piece(5, 19));
    expect(fs.readFileSync(partPath(s.id)).equals(bytes)).toBe(true);
  });

  it('never writes past a piece\'s declared range', async () => {
    const s = await startUpload('u1', { fileName: 'long.mp4', size: bytes.length, mimeType: 'video/mp4' });
    await expect(appendChunk('u1', s.id, range(0, 3), piece(0, 9))).rejects.toThrow('longer than its Content-Range');
    await expect(appendChunk('u1', s.id, 'bytes 0-3/99', piece(0, 3))).rejects.toThrow('does not fit');
  });

  it('refuses up front what the final upload would refuse', async () => {
    await expect(startUpload('u1', { fileName: 'tool.exe', size: 10 })).rejects.toThrow('not permitted');
    await expect(startUpload('u1', { fileName: 'a.pdf.exe', size: 10 })).rejects.toThrow();
    await expect(startUpload('u1', { fileName: '../x.mp4', size: 10 })).rejects.toThrow('valid file name');
    limitBytes = 10;
    await expect(startUpload('u1', { fileName: 'big.mp4', size: 11 })).rejects.toThrow('maximum size');
  });

  it('hides one user\'s upload from another', async () => {
    const s = await startUpload('u1', { fileName: 'mine.mp4', size: bytes.length, mimeType: 'video/mp4' });
    expect(() => uploadStatus('u2', s.id)).toThrow('Upload not found');
    await expect(appendChunk('u2', s.id, range(0, 3), piece(0, 3))).rejects.toMatchObject({ statusCode: 404 });
    expect(() => cancelUpload('u2', s.id)).toThrow('Upload not found');
  });

  it('hands the route a copy of a finished upload, shaped like the file multer would have made', async () => {
    const id = await finished('handoff.mp4');
    const partial = await startUpload('u1', { fileName: 'half.mp4', size: bytes.length, mimeType: 'video/mp4' });
    await appendChunk('u1', partial.id, range(0, 9), piece(0, 9));
    await expect(finalize({ uploadId: partial.id })).rejects.toThrow('not finished');

    const call = await finalize({ uploadId: id });
    expect(call.req.file).toMatchObject({ originalname: 'handoff.mp4', mimetype: 'video/mp4', size: 20 });
    expect(call.req.file.filename).toMatch(/\.mp4$/);
    expect(call.req.file.path).not.toBe(partPath(id));
    expect(fs.readFileSync(call.req.file.path).equals(bytes)).toBe(true);
  });

  it('after a successful save the staged bytes are released and a retried call gets the same answer', async () => {
    const id = await finished('saved.mp4');
    const call = await finalize({ uploadId: id });
    fs.renameSync(call.req.file.path, path.join(tmp, 'stored-1.mp4')); // storage takes the hand-off copy
    call.answer(201, { success: true, data: { id: 'material-1' } });
    expect(fs.existsSync(partPath(id))).toBe(false);
    // The browser never saw the answer: the upload reports itself complete, and the retry
    // gets the saved answer without reaching the route (no second material).
    expect(uploadStatus('u1', id)).toMatchObject({ complete: true });
    const retry = await finalize({ uploadId: id });
    expect(retry.reachedRoute).toBe(false);
    expect(retry.sent).toEqual({ status: 201, body: { success: true, data: { id: 'material-1' } } });
    // The same upload cannot be saved a second time through another route.
    await expect(finalize({ uploadId: id }, 'POST /api/materials/x/replace')).rejects.toThrow('already been saved');
  });

  it('a failed save keeps the staged bytes, even after storage consumed its copy, so a retry needs no re-upload', async () => {
    const id = await finished('retry.mp4');
    const call = await finalize({ uploadId: id });
    fs.renameSync(call.req.file.path, path.join(tmp, 'stored-2.mp4')); // storage succeeded …
    call.answer(500, { success: false, error: { message: 'database unavailable' } }); // … the record did not
    expect(fs.readFileSync(partPath(id)).equals(bytes)).toBe(true);
    const retry = await finalize({ uploadId: id });
    expect(retry.reachedRoute).toBe(true);
    expect(fs.readFileSync(retry.req.file.path).equals(bytes)).toBe(true);
    retry.answer(201, { success: true });
  });

  it('removes a hand-off copy the route did not consume', async () => {
    const id = await finished('refused.mp4');
    const call = await finalize({ uploadId: id });
    call.answer(400, { success: false, error: { message: 'duplicate name' } });
    expect(fs.existsSync(call.req.file.path)).toBe(false);
    expect(fs.existsSync(partPath(id))).toBe(true);
  });

  it('in a bulk upload, a refused file stays ready to retry while the saved ones are released', async () => {
    const ok = await finished('ok.mp4');
    const bad = await finished('dup.mp4');
    const call = await finalize({ uploadIds: [ok, bad] }, 'POST /api/materials/bulk', 'files');
    call.answer(200, { success: true, data: { uploaded: 1, failed: 1, errors: [{ fileName: 'dup.mp4', error: 'duplicate name' }] } });
    expect(fs.existsSync(partPath(ok))).toBe(false);
    expect(fs.existsSync(partPath(bad))).toBe(true);
    // Chosen again on its own, the refused file goes to the route again.
    const again = await finalize({ uploadIds: [bad] }, 'POST /api/materials/bulk', 'files');
    expect(again.reachedRoute).toBe(true);
    again.answer(200, { success: true, data: { uploaded: 1, failed: 0, errors: [] } });
    expect(fs.existsSync(partPath(bad))).toBe(false);
  });

  it('when every file of a bulk upload was refused, a retry tries again instead of replaying the failure', async () => {
    const a = await finished('down-a.mp4');
    const b = await finished('down-b.mp4');
    const body = { uploadIds: [a, b], topicId: 't1' };
    const call = await finalize(body, 'POST /api/materials/bulk', 'files');
    call.answer(200, { success: true, data: { uploaded: 0, failed: 2, errors: [{ fileName: 'down-a.mp4', error: 'storage unavailable' }, { fileName: 'down-b.mp4', error: 'storage unavailable' }] } });
    expect(fs.existsSync(partPath(a)) && fs.existsSync(partPath(b))).toBe(true);
    // Storage is back: the same batch reaches the route again.
    const again = await finalize(body, 'POST /api/materials/bulk', 'files');
    expect(again.reachedRoute).toBe(true);
    again.answer(200, { success: true, data: { uploaded: 2, failed: 0, errors: [] } });
    expect(fs.existsSync(partPath(a)) || fs.existsSync(partPath(b))).toBe(false);
  });

  it('never replays a saved answer for the same uploads sent to a different course', async () => {
    const id = await finished('course.mp4');
    const call = await finalize({ uploadIds: [id], topicId: 'course-A' }, 'POST /api/materials/bulk', 'files');
    call.answer(200, { success: true, data: { uploaded: 1, failed: 0, errors: [] } });
    // Same course: the saved answer again.
    const same = await finalize({ uploadIds: [id], topicId: 'course-A' }, 'POST /api/materials/bulk', 'files');
    expect(same.reachedRoute).toBe(false);
    // Another course: refused, not answered with course A's result.
    await expect(finalize({ uploadIds: [id], topicId: 'course-B' }, 'POST /api/materials/bulk', 'files')).rejects.toThrow('already been saved');
  });

  it('refuses a second save while the first is still running, and never cleans it up meanwhile', async () => {
    const id = await finished('busy.mp4');
    const call = await finalize({ uploadId: id });
    expect(isFinalizing(id)).toBe(true);
    await expect(finalize({ uploadId: id })).rejects.toMatchObject({ statusCode: 409 });
    expect(() => cancelUpload('u1', id)).toThrow('being saved');
    removeStaleSessions(Date.now() + RESUMABLE_STALE_MS + 1000);
    expect(fs.existsSync(partPath(id))).toBe(true);
    expect(fs.existsSync(call.req.file.path)).toBe(true);
    call.answer(201, { success: true });
    expect(isFinalizing(id)).toBe(false);
  });

  it('leaves a direct multipart upload untouched', async () => {
    const req: any = { user: { id: 'u1' }, file: { originalname: 'direct.pdf' }, body: { uploadId: 'ignored' } };
    await new Promise<void>((resolve) => attachStagedUploads('file')(req, {} as any, () => resolve()));
    expect(req.file.originalname).toBe('direct.pdf');
  });

  it('discards an untouched session after a day, and sweeps on a timer as well as on new uploads', async () => {
    const s = await startUpload('u1', { fileName: 'stale.mp4', size: bytes.length, mimeType: 'video/mp4' });
    expect(uploadStatus('u1', s.id).id).toBe(s.id);
    removeStaleSessions(Date.now() + RESUMABLE_STALE_MS + 1000);
    expect(() => uploadStatus('u1', s.id)).toThrow('Upload not found');
    const timer = startResumableCleanup();
    expect(timer.hasRef()).toBe(false); // never keeps the process alive
    clearInterval(timer);
  });
});
