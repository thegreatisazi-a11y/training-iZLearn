import { AxiosError } from 'axios';
import { api } from '@/lib/axios';

/**
 * Resumable upload for large training materials (see backend resumableUpload.service).
 *
 * A file at or above RESUMABLE_MIN_BYTES is sent in pieces to a staging session. If the
 * connection drops, the uploader waits, asks the server how much arrived and carries on
 * from there. If the page is closed, choosing the same file again resumes the same session
 * (remembered in localStorage for the server's 24-hour window). The finished upload is then
 * handed to the ordinary upload route as `uploadId`.
 */
export const RESUMABLE_MIN_BYTES = 64 * 1024 * 1024;
/**
 * Waits between attempts after a failed piece: about 4 minutes in all before giving up.
 * Capped at 10 s so the upload carries on soon after the connection or server is back.
 */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, ...Array<number>(22).fill(10_000)];

interface UploadStatus { id: string; size: number; received: number; complete: boolean; chunkBytes: number }

const sessionKey = (file: File) => `izlearn:upload:${file.name}:${file.size}:${file.lastModified}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const statusOf = (id: string) => api.get(`/materials/uploads/${id}`).then((r) => r.data.data as UploadStatus);

/** Whether `files` should go through the resumable path rather than one multipart request. */
export const needsResumable = (files: File[]) => files.some((f) => f.size >= RESUMABLE_MIN_BYTES);

async function openSession(file: File): Promise<UploadStatus> {
  const saved = localStorage.getItem(sessionKey(file));
  if (saved) {
    try {
      const status = await statusOf(saved);
      if (status.size === file.size) return status;
    } catch {
      // Expired or unknown: start a new session below.
    }
  }
  const created = await api.post('/materials/uploads', { fileName: file.name, size: file.size, mimeType: file.type })
    .then((r) => r.data.data as UploadStatus);
  localStorage.setItem(sessionKey(file), created.id);
  return created;
}

/** Errors that a retry cannot fix (validation, permission, expired session). */
function isPermanent(err: unknown): boolean {
  const status = (err as AxiosError)?.response?.status;
  return status !== undefined && status >= 400 && status < 500 && ![408, 409, 429].includes(status);
}

function retryAfterMs(err: unknown): number | undefined {
  const header = (err as AxiosError)?.response?.headers?.['retry-after'];
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** Send one file; resolves to the staged upload's id once every byte has arrived. */
export async function uploadResumable(file: File, onBytes?: (sent: number) => void): Promise<string> {
  const session = await openSession(file);
  let received = session.received;
  let failures = 0;
  onBytes?.(received);
  while (received < file.size) {
    const end = Math.min(received + session.chunkBytes, file.size) - 1;
    const start = received;
    try {
      const res = await api.put(`/materials/uploads/${session.id}`, file.slice(start, end + 1), {
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${end}/${file.size}` },
        onUploadProgress: (e) => onBytes?.(start + e.loaded),
      });
      received = (res.data.data as UploadStatus).received;
      failures = 0;
    } catch (err) {
      if (isPermanent(err)) {
        if ((err as AxiosError)?.response?.status === 404) localStorage.removeItem(sessionKey(file));
        throw err;
      }
      if (failures >= RETRY_DELAYS_MS.length) {
        const pct = Math.floor((received / file.size) * 100);
        throw new Error(`The upload of "${file.name}" was interrupted at ${pct}%. Choose the same file again to continue from there.`);
      }
      await sleep(retryAfterMs(err) ?? RETRY_DELAYS_MS[failures]);
      failures += 1;
      // A dropped piece may have been partly saved: continue from what actually arrived.
      try { received = (await statusOf(session.id)).received; } catch { /* still offline; the next attempt retries */ }
    }
    onBytes?.(received);
  }
  return session.id;
}

/**
 * Stage several files, reporting overall progress as 0–99 (100 is left for the final call).
 * Returns the upload ids in the same order as `files`.
 */
export async function stageFiles(files: File[], onProgress?: (pct: number) => void): Promise<string[]> {
  const total = files.reduce((sum, f) => sum + f.size, 0) || 1;
  const sent = files.map(() => 0);
  const ids: string[] = [];
  for (const [i, file] of files.entries()) {
    ids.push(await uploadResumable(file, (bytes) => {
      sent[i] = bytes;
      onProgress?.(Math.min(99, Math.floor((sent.reduce((a, b) => a + b, 0) / total) * 100)));
    }));
  }
  return ids;
}

/** After the final upload call succeeded: the staged session no longer exists. */
export function forgetStaged(files: File[]): void {
  for (const file of files) localStorage.removeItem(sessionKey(file));
}
