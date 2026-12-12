import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = { received: 0, size: 0, puts: [] as string[], failNextPut: false, created: 0 };
vi.mock('@/lib/axios', () => ({
  api: {
    post: vi.fn(async (url: string, body: { size: number }) => {
      server.created += 1; server.size = body.size; server.received = 0;
      return { data: { data: { id: 'up-1', size: body.size, received: 0, complete: false, chunkBytes: 10 } } };
    }),
    get: vi.fn(async () => ({ data: { data: { id: 'up-1', size: server.size, received: server.received, complete: server.received === server.size, chunkBytes: 10 } } })),
    put: vi.fn(async (_url: string, blob: Blob, cfg: { headers: Record<string, string> }) => {
      const range = cfg.headers['Content-Range'];
      server.puts.push(range);
      const [, start, end] = /bytes (\d+)-(\d+)\//.exec(range)!.map(Number);
      if (start !== server.received) throw Object.assign(new Error('conflict'), { response: { status: 409, headers: {} } });
      if (server.failNextPut) {
        // The connection drops after 4 bytes of this piece reached the server.
        server.failNextPut = false; server.received += 4;
        throw new Error('Network Error');
      }
      expect(blob.size).toBe(end - start + 1);
      server.received = end + 1;
      return { data: { data: { id: 'up-1', size: server.size, received: server.received, complete: server.received === server.size, chunkBytes: 10 } } };
    }),
  },
}));

import { needsResumable, RESUMABLE_MIN_BYTES, uploadResumable } from './resumableUpload';

const file = new File(['0123456789abcdefghijklmnopqrstuvwxy'], 'video.mp4', { type: 'video/mp4', lastModified: 1 }); // 35 bytes

describe('resumable upload in the browser', () => {
  beforeEach(() => { localStorage.clear(); Object.assign(server, { received: 0, size: 0, puts: [], failNextPut: false, created: 0 }); });

  it('uses pieces only for large files', () => {
    expect(needsResumable([new File(['x'], 'a.pdf')])).toBe(false);
    expect(needsResumable([{ size: RESUMABLE_MIN_BYTES } as File])).toBe(true);
  });

  it('after a dropped piece, continues from the bytes the server actually received', async () => {
    let calls = 0;
    const progress: number[] = [];
    // Fail the second piece.
    const { api } = await import('@/lib/axios');
    const put = vi.mocked(api.put);
    const original = put.getMockImplementation()!;
    put.mockImplementation(async (...args: Parameters<typeof original>) => {
      calls += 1;
      if (calls === 2) server.failNextPut = true;
      return original(...args);
    });
    const id = await uploadResumable(file, (sent) => progress.push(sent));
    expect(id).toBe('up-1');
    expect(server.received).toBe(35);
    // Piece 2 (10-19) dropped after 4 bytes, so the next piece starts at byte 14, not 10 or 20.
    expect(server.puts).toEqual(['bytes 0-9/35', 'bytes 10-19/35', 'bytes 14-23/35', 'bytes 24-33/35', 'bytes 34-34/35']);
    expect(progress[progress.length - 1]).toBe(35);
    put.mockImplementation(original);
  }, 10_000);

  it('resumes the same server session when the same file is chosen again', async () => {
    server.size = 35;
    localStorage.setItem(`izlearn:upload:${file.name}:${file.size}:${file.lastModified}`, 'up-1');
    server.received = 20; // 20 bytes arrived before the page was closed
    await uploadResumable(file);
    expect(server.created).toBe(0);
    expect(server.puts[0]).toBe('bytes 20-29/35');
  });
});
