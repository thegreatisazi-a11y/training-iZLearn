import fs from 'fs';
import os from 'os';
import path from 'path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-store-'));
jest.mock('../config/prisma', () => ({ prisma: {} }));
jest.mock('../config/env', () => ({ env: { r2: { enabled: false }, storage: { root } } }));

import { putFile } from '../services/storage.service';

describe('putFile to local storage', () => {
  const previous = process.env.STORAGE_DRIVER;
  beforeAll(() => { process.env.STORAGE_DRIVER = 'local'; });
  afterAll(() => { process.env.STORAGE_DRIVER = previous; fs.rmSync(root, { recursive: true, force: true }); });

  function staged(text: string) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'staged-')), 'upload.mp4');
    fs.writeFileSync(file, text);
    return file;
  }

  it('moves a staged upload into storage by rename', async () => {
    const file = staged('same volume');
    await putFile('materials/a.mp4', file, 'video/mp4');
    expect(fs.readFileSync(path.join(root, 'materials', 'a.mp4'), 'utf8')).toBe('same volume');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('copies without blocking when the staging area is on another disk (EXDEV)', async () => {
    const file = staged('other volume');
    const rename = jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); });
    const copySync = jest.spyOn(fs, 'copyFileSync');
    await putFile('materials/b.mp4', file, 'video/mp4');
    expect(rename).toHaveBeenCalled();
    expect(copySync).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(root, 'materials', 'b.mp4'), 'utf8')).toBe('other volume');
    expect(fs.existsSync(file)).toBe(false);
  });
});
