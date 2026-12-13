import { randomUUID } from 'crypto';
import * as storage from './storage.service';
import { logger } from '../config/logger';
import { AppError } from '../utils/response';

/**
 * The organisation logo. It is uploaded on the System Configuration page and kept in
 * file storage under `branding/logo-<id>.<ext>`, a new key for every upload; `org.logo_path`
 * holds that key (or an https:// address). A new key means a replacement is always a
 * change of `org.logo_path`, so it is e-signed and audited like any setting, and the image
 * in use only changes when that audited update commits. Earlier logos are kept, so the old
 * value in the audit trail still names a real file. (`branding/logo.<ext>`, the key used
 * before, is still read.) Reports, certificates and printed documents are rendered by
 * server-side Chromium, which cannot fetch a relative path such as the old default
 * "/assets/logo.png" — that file never existed, so no logo was ever printed. The logo is
 * therefore handed to every renderer as a data: URI.
 */
export const LOGO_MAX_BYTES = 1024 * 1024;
const TYPES: Record<string, { ext: string; magic: number[] }> = {
  'image/png': { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  'image/jpeg': { ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
};

/** Check and store an uploaded logo (a data: URI); returns the key to save in org.logo_path. */
export async function storeLogo(dataUrl: string): Promise<string> {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl ?? '');
  if (!m) throw AppError.badRequest('Upload a PNG or JPEG image.');
  const type = TYPES[m[1]];
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) throw AppError.badRequest('The image is empty.');
  if (bytes.length > LOGO_MAX_BYTES) throw AppError.badRequest('The logo must be at most 1 MB.');
  // Trust the bytes, not the label: an SVG or HTML file renamed .png must not be stored.
  if (!type.magic.every((b, i) => bytes[i] === b)) throw AppError.badRequest('The file is not a PNG or JPEG image.');
  const key = `branding/logo-${randomUUID()}.${type.ext}`;
  await storage.putBuffer(key, bytes, m[1]);
  return key;
}

/** A stored logo key: `branding/logo-<id>.<ext>`, or the older fixed `branding/logo.<ext>`. */
const LOGO_KEY = /^branding\/logo(?:-[0-9a-f-]{36})?\.(png|jpe?g)$/;

let cached: { key: string; uri: string } | null = null;

/** What renderers get for `org.logo_path`: a data: URI, an https:// address, or '' (no logo). */
export async function resolveLogo(value: string): Promise<string> {
  const v = (value ?? '').trim();
  if (/^https:\/\//i.test(v)) return v;
  const m = LOGO_KEY.exec(v);
  if (!m) return '';
  if (cached?.key === v) return cached.uri;
  try {
    const bytes = await storage.getBuffer(v);
    const uri = `data:image/${m[1] === 'png' ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
    cached = { key: v, uri };
    return uri;
  } catch (err) {
    logger.warn('Organisation logo could not be read; printing without it.', { key: v, err: (err as Error).message });
    return '';
  }
}

/** Forget the cached logo after it is replaced or removed. */
export function forgetLogo(): void {
  cached = null;
}
