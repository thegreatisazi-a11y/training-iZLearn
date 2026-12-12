import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resumable-'));
let limitBytes = 0;
jest.mock('../config/env', () => ({ env: { storage: { tmp } } }));
jest.mock('../services/uploadPolicy.service', () => ({
  getUploadLimitBytes: async () => limitBytes,
  uploadLimitMessage: (b: number) => `File exceeds the maximum size of ${b} bytes.`,
}));

import {
  appendChunk, cancelUpload, removeStaleSessions, RESUMABLE_STALE_MS, partPath, releaseIfStored, startUpload, stagedFile, uploadStatus,
} from '../services/resumableUpload.service';
import { attachStagedUploads } from '../middlewares/stagedUpload.middleware';

const bytes = Buffer.from('0123456789abcdefghij'); // 20 bytes
const piece = (from: number, to: number) => Readable.from([bytes.subarray(from, to + 1)]);
const range = (from: number, to: number) => `bytes ${from}-${to}/${bytes.length}`;

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => { limitBytes = 0; });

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

  it('hands only a finished upload to the upload route, as the file multer would have made', async () => {
    const s = await startUpload('u1', { fileName: 'handoff.mp4', size: bytes.length, mimeType: 'video/mp4' });
    await appendChunk('u1', s.id, range(0, 9), piece(0, 9));
    expect(() => stagedFile('u1', s.id, 'file')).toThrow('not finished');
    await appendChunk('u1', s.id, range(10, 19), piece(10, 19));

    const listeners: Record<string, () => void> = {};
    const req: any = { user: { id: 'u1' }, body: { uploadId: s.id } };
    const res: any = { once: (event: string, fn: () => void) => { listeners[event] = fn; } };
    await new Promise<void>((resolve, reject) => attachStagedUploads('file')(req, res, (err?: unknown) => (err ? reject(err) : resolve())));
    expect(req.file).toMatchObject({ originalname: 'handoff.mp4', mimetype: 'video/mp4', size: 20, path: partPath(s.id) });
    expect(req.file.filename).toMatch(/\.mp4$/);

    // Storage moved the bytes into place: the session is forgotten once the response is sent.
    fs.renameSync(partPath(s.id), path.join(tmp, 'stored.mp4'));
    listeners.finish();
    expect(() => uploadStatus('u1', s.id)).toThrow('Upload not found');
  });

  it('leaves a direct multipart upload untouched', async () => {
    const req: any = { user: { id: 'u1' }, file: { originalname: 'direct.pdf' }, body: { uploadId: 'ignored' } };
    await new Promise<void>((resolve) => attachStagedUploads('file')(req, {} as any, () => resolve()));
    expect(req.file.originalname).toBe('direct.pdf');
  });

  it('keeps a session whose final call failed, and discards it after a day untouched', async () => {
    const s = await startUpload('u1', { fileName: 'stale.mp4', size: bytes.length, mimeType: 'video/mp4' });
    releaseIfStored(s.id); // the bytes are still staged, so nothing is forgotten
    expect(uploadStatus('u1', s.id).id).toBe(s.id);
    removeStaleSessions(Date.now() + RESUMABLE_STALE_MS + 1000);
    expect(() => uploadStatus('u1', s.id)).toThrow('Upload not found');
  });
});
