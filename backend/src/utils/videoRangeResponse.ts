import { Request, Response } from 'express';
import * as storage from '../services/storage.service';
import { contentTypeForExt } from './fileUtils';
import { parseVideoRange } from './videoPlayback';

/** Serve the requested file segment without loading a local video into memory. */
export async function sendVideoRange(req: Request, res: Response, key: string, fileType: string): Promise<void> {
  const size = await storage.getObjectSize(key);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', contentTypeForExt(fileType));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Tell nginx to forward video bytes as they arrive instead of buffering the response.
  res.setHeader('X-Accel-Buffering', 'no');
  // Helmet marks every API response same-site only. A frontend on another site (e.g. Vercel
  // in front of a Render API) embeds this <video> cross-site, which the browser would block
  // (ERR_BLOCKED_BY_RESPONSE.NotSameSite). Access is already enforced by the material-,
  // user- and session-bound playback ticket, so the bytes themselves may be embedded anywhere.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  const range = parseVideoRange(req.headers.range, size);
  if (!range) {
    res.setHeader('Content-Range', `bytes */${size}`);
    res.status(416).end();
    return;
  }
  res.setHeader('Content-Length', String(range.end - range.start + 1));
  if (range.partial) {
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.status(206);
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = await storage.getRangeStream(key, range.start, range.end);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
