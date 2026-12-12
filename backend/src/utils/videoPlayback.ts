import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

const PLAYBACK_SECONDS = 8 * 60 * 60;
const playbackSecret = () => createHmac('sha256', env.jwt.accessSecret).update('izlearn-video-playback-v1').digest();

export function videoCookieName(materialId: string): string {
  return `izlearn_video_${materialId}`;
}

export function createVideoTicket(userId: string, sessionId: string, materialId: string, roleContext: string): string {
  return jwt.sign({ sub: userId, sid: sessionId, mid: materialId, rc: roleContext, purpose: 'video' }, playbackSecret(), {
    expiresIn: PLAYBACK_SECONDS,
  });
}

export function verifyVideoTicket(token: string, materialId: string): { userId: string; sessionId: string; roleContext: string } {
  const payload = jwt.verify(token, playbackSecret()) as jwt.JwtPayload;
  if (payload.purpose !== 'video' || payload.mid !== materialId ||
      typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || typeof payload.rc !== 'string') {
    throw new Error('Invalid video ticket');
  }
  return { userId: payload.sub, sessionId: payload.sid, roleContext: payload.rc };
}

export const VIDEO_TICKET_MAX_AGE_MS = PLAYBACK_SECONDS * 1000;

export type ByteRange = { start: number; end: number; partial: boolean };

/** Handles the single byte range used by native players, including suffix and open-ended ranges. */
export function parseVideoRange(header: string | undefined, size: number): ByteRange | null {
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  if (!header) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const first = match[1] ? Number(match[1]) : null;
  const last = match[2] ? Number(match[2]) : null;
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return null;
  if (first === null) {
    if (last === null || last <= 0) return null;
    return { start: Math.max(0, size - last), end: size - 1, partial: true };
  }
  if (first >= size || (last !== null && last < first)) return null;
  return { start: first, end: Math.min(last ?? size - 1, size - 1), partial: true };
}
