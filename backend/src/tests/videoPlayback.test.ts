import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import express from 'express';
import request from 'supertest';
import { env } from '../config/env';
import { getObjectSize, getRangeStream } from '../services/storage.service';
import { createVideoTicket, parseVideoRange, verifyVideoTicket } from '../utils/videoPlayback';
import { sendVideoRange } from '../utils/videoRangeResponse';

async function readBytes(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('progressive video byte ranges', () => {
  it('parses initial, seek, suffix, and invalid ranges', () => {
    expect(parseVideoRange('bytes=0-1023', 5000)).toEqual({ start: 0, end: 1023, partial: true });
    expect(parseVideoRange('bytes=4096-', 5000)).toEqual({ start: 4096, end: 4999, partial: true });
    expect(parseVideoRange('bytes=-128', 5000)).toEqual({ start: 4872, end: 4999, partial: true });
    expect(parseVideoRange(undefined, 5000)).toEqual({ start: 0, end: 4999, partial: false });
    expect(parseVideoRange('bytes=5000-', 5000)).toBeNull();
    expect(parseVideoRange('bytes=4-3', 5000)).toBeNull();
    expect(parseVideoRange('bytes=0-1,3-4', 5000)).toBeNull();
    expect(parseVideoRange('bytes=0-', 0)).toBeNull();
  });

  it('limits a playback ticket to its material and active user/session identity', () => {
    const ticket = createVideoTicket('user-1', 'session-1', 'material-1', 'trainer-context');
    expect(verifyVideoTicket(ticket, 'material-1')).toEqual({ userId: 'user-1', sessionId: 'session-1', roleContext: 'trainer-context' });
    expect(() => verifyVideoTicket(ticket, 'material-2')).toThrow();
  });

  it.each([
    // Approximate file sizes at 500 kb/s, within the existing 1 GiB upload cap.
    ['10 seconds', 625_000],
    ['1 minute', 3_750_000],
    ['20 minutes', 75_000_000],
    ['1 hour', 225_000_000],
    ['4 hours', 900_000_000],
  ])('accepts initial and seek requests for a %s video size', (_duration, size) => {
    expect(parseVideoRange('bytes=0-65535', size)).toEqual({ start: 0, end: 65535, partial: true });
    expect(parseVideoRange(`bytes=${size - 65536}-`, size))
      .toEqual({ start: size - 65536, end: size - 1, partial: true });
  });

  it('streams only requested local file bytes, including a seek near the end', async () => {
    const size = 128 * 1024;
    const previousDriver = process.env.STORAGE_DRIVER;
    const previousRoot = env.storage.root;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'izlearn-video-range-'));
    process.env.STORAGE_DRIVER = 'local';
    env.storage.root = tempRoot;
    try {
      // A sparse file represents the byte size at about 2 Mb/s without allocating gigabytes.
      const filePath = path.join(tempRoot, 'sample.mp4');
      const descriptor = fs.openSync(filePath, 'w');
      try {
        fs.writeSync(descriptor, Buffer.from('video-start'));
        fs.writeSync(descriptor, Buffer.from('video-end'), 0, 9, size - 9);
      } finally {
        fs.closeSync(descriptor);
      }
      expect(await getObjectSize('sample.mp4')).toBe(size);
      expect(await readBytes(await getRangeStream('sample.mp4', 0, 10))).toEqual(Buffer.from('video-start'));
      expect(await readBytes(await getRangeStream('sample.mp4', size - 9, size - 1))).toEqual(Buffer.from('video-end'));
    } finally {
      env.storage.root = previousRoot;
      if (previousDriver === undefined) delete process.env.STORAGE_DRIVER;
      else process.env.STORAGE_DRIVER = previousDriver;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('responds to player range requests with partial content and rejects invalid seeks', async () => {
    const previousDriver = process.env.STORAGE_DRIVER;
    const previousRoot = env.storage.root;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'izlearn-video-http-'));
    process.env.STORAGE_DRIVER = 'local';
    env.storage.root = tempRoot;
    try {
      fs.writeFileSync(path.join(tempRoot, 'clip.mp4'), Buffer.from('0123456789'));
      const app = express();
      app.get('/video', (req, res, next) => { void sendVideoRange(req, res, 'clip.mp4', 'mp4').catch(next); });
      const partial = await request(app).get('/video').set('Range', 'bytes=2-5');
      expect(partial.status).toBe(206);
      expect(partial.headers['accept-ranges']).toBe('bytes');
      expect(partial.headers['content-range']).toBe('bytes 2-5/10');
      expect(partial.headers['content-length']).toBe('4');
      expect(partial.headers['x-accel-buffering']).toBe('no');
      expect(partial.body.toString()).toBe('2345');
      const invalid = await request(app).get('/video').set('Range', 'bytes=10-');
      expect(invalid.status).toBe(416);
      expect(invalid.headers['content-range']).toBe('bytes */10');
    } finally {
      env.storage.root = previousRoot;
      if (previousDriver === undefined) delete process.env.STORAGE_DRIVER;
      else process.env.STORAGE_DRIVER = previousDriver;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
