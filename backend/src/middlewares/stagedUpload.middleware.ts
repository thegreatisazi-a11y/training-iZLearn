import type { Response } from 'express';
import { asyncHandler, AppError } from '../utils/response';
import { beginFinalize, finishFinalize } from '../services/resumableUpload.service';

/**
 * Lets an upload route take a finished resumable upload in place of a multipart file:
 * `{ uploadId }` for a single-file route, `{ uploadIds: [...] }` for bulk. Placed after the
 * route's multer handler, so a direct upload is untouched and everything after this
 * (permission already checked, validation, storage, audit) runs exactly as it does for
 * a multipart file.
 *
 * The route receives hand-off copies, never the staged bytes themselves, and the staged
 * bytes are released only when the route answers successfully (see beginFinalize). A
 * retry of a call that already succeeded gets the same answer again rather than a second
 * material.
 */
export function attachStagedUploads(field: 'file' | 'files') {
  return asyncHandler(async (req, res, next) => {
    if (req.file || (Array.isArray(req.files) && req.files.length)) return next();
    const raw = field === 'file' ? [req.body?.uploadId] : req.body?.uploadIds;
    const ids = (Array.isArray(raw) ? raw : []).filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (!ids.length) return next();
    if (ids.length > 50) throw AppError.badRequest('At most 50 files can be uploaded at once.');

    // The destination is part of the call: the same uploads sent to another course (topicId
    // in the body) must not be answered with the result saved for the first one.
    const target = typeof req.body?.topicId === 'string' ? req.body.topicId : '';
    const route = `${req.method} ${req.baseUrl}${req.path}|topic=${target}`;
    const started = beginFinalize(req.user!.id, ids, field, route);
    if ('replay' in started) {
      res.status(started.replay.status).json(started.replay.body);
      return;
    }
    const { files, requestKey } = started;
    settleWhenAnswered(res, (statusCode, body) =>
      finishFinalize(ids, files, requestKey, statusCode, body, field === 'files' ? refusedFileNames(body) : new Set()));
    if (field === 'file') req.file = files[0];
    else req.files = files;
    next();
  });
}

/**
 * Run `settle` once with the route's answer — success or the error handler's response —
 * at the moment it is sent. Not on 'close': the client may disconnect while a multi-GB file
 * is still being saved, and the route keeps working after that.
 */
function settleWhenAnswered(res: Response, settle: (statusCode: number, body: unknown) => void): void {
  const json = res.json.bind(res);
  let settled = false;
  const once = (statusCode: number, body: unknown) => {
    if (settled) return;
    settled = true;
    try { settle(statusCode, body); } catch { /* never block the answer */ }
  };
  res.json = (body: unknown) => {
    once(res.statusCode, body);
    return json(body);
  };
  // An answer sent some other way (not JSON) still releases the session; with no body to
  // replay it counts as a failure, so the staged bytes are kept.
  res.once?.('finish', () => once(500, undefined));
}

/** Files a bulk answer reports as refused: `{ data: { errors: [{ fileName }] } }`. */
function refusedFileNames(body: unknown): Set<string> {
  const errors = (body as { data?: { errors?: { fileName?: unknown }[] } } | null)?.data?.errors;
  return new Set((Array.isArray(errors) ? errors : []).map((e) => e?.fileName).filter((n): n is string => typeof n === 'string'));
}
