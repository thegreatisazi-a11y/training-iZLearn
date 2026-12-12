const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
let failPart = 0;
jest.mock('@aws-sdk/client-s3', () => {
  const command = (name: string) => class { constructor(public input: Record<string, unknown>) { (this as any).name = name; } };
  return {
    S3Client: class {
      async send(cmd: { name: string; input: Record<string, unknown> }) {
        // Copy the body: the uploader reuses one buffer for every part.
        const input = { ...cmd.input, Body: Buffer.isBuffer(cmd.input.Body) ? Buffer.from(cmd.input.Body) : cmd.input.Body };
        sent.push({ name: cmd.name, input });
        if (cmd.name === 'CreateMultipartUpload') return { UploadId: 'up-1' };
        if (cmd.name === 'UploadPart') {
          if (failPart && cmd.input.PartNumber === failPart) throw new Error('network');
          return { ETag: `etag-${cmd.input.PartNumber}` };
        }
        return {};
      }
    },
    PutObjectCommand: command('PutObject'), GetObjectCommand: command('GetObject'), CopyObjectCommand: command('CopyObject'),
    DeleteObjectCommand: command('DeleteObject'), HeadObjectCommand: command('HeadObject'),
    CreateMultipartUploadCommand: command('CreateMultipartUpload'), UploadPartCommand: command('UploadPart'),
    CompleteMultipartUploadCommand: command('CompleteMultipartUpload'), AbortMultipartUploadCommand: command('AbortMultipartUpload'),
  };
});
jest.mock('../config/prisma', () => ({ prisma: {} }));
jest.mock('../config/env', () => ({ env: { r2: { bucket: 'b', endpoint: 'http://r2', accessKeyId: 'k', secretAccessKey: 's', enabled: true }, storage: { root: '.' } } }));

import fs from 'fs';
import os from 'os';
import path from 'path';
import { putFile } from '../services/storage.service';

const MB = 1024 * 1024;
function tempFile(bytes: number): { file: string; data: Buffer } {
  const data = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i += 4096) data[i] = (i / 4096) % 251;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r2-')), 'upload.mp4');
  fs.writeFileSync(file, data);
  return { file, data };
}

// Writes and reads 40 MB temp files; leave room for a slow or busy disk.
jest.setTimeout(30_000);

describe('putFile to R2', () => {
  beforeEach(() => { sent.length = 0; failPart = 0; });

  it('sends a small file in one PUT', async () => {
    const { file } = tempFile(MB);
    await putFile('materials/a.mp4', file, 'video/mp4');
    expect(sent.map((s) => s.name)).toEqual(['PutObject']);
    // The temp file is removed in the background (best-effort), so wait for it.
    for (let i = 0; i < 50 && fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
    expect(fs.existsSync(file)).toBe(false);
  });

  it('uploads a large video in 16 MB parts that reassemble to the original bytes', async () => {
    const { file, data } = tempFile(40 * MB);
    await putFile('materials/big.mp4', file, 'video/mp4');
    const parts = sent.filter((s) => s.name === 'UploadPart');
    expect(sent[0].name).toBe('CreateMultipartUpload');
    expect(parts.map((p) => (p.input.Body as Buffer).length)).toEqual([16 * MB, 16 * MB, 8 * MB]);
    expect(Buffer.concat(parts.map((p) => p.input.Body as Buffer)).equals(data)).toBe(true);
    const complete = sent[sent.length - 1];
    expect(complete.name).toBe('CompleteMultipartUpload');
    expect((complete.input.MultipartUpload as { Parts: unknown[] }).Parts).toEqual([
      { ETag: 'etag-1', PartNumber: 1 }, { ETag: 'etag-2', PartNumber: 2 }, { ETag: 'etag-3', PartNumber: 3 },
    ]);
  });

  it('aborts the multipart upload when a part fails, so R2 keeps no orphaned parts', async () => {
    failPart = 2;
    const { file } = tempFile(40 * MB);
    await expect(putFile('materials/big.mp4', file, 'video/mp4')).rejects.toThrow('network');
    expect(sent.map((s) => s.name)).toEqual(['CreateMultipartUpload', 'UploadPart', 'UploadPart', 'AbortMultipartUpload']);
  });
});
