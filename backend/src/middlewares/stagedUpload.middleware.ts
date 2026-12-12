import { asyncHandler, AppError } from '../utils/response';
import { releaseIfStored, stagedFile } from '../services/resumableUpload.service';

/**
 * Lets an upload route take a finished resumable upload in place of a multipart file:
 * `{ uploadId }` for a single-file route, `{ uploadIds: [...] }` for bulk. Placed after the
 * route's multer handler, so a direct upload is untouched and everything after this
 * (permission already checked, validation, storage, audit) runs exactly as it does for
 * a multipart file.
 */
export function attachStagedUploads(field: 'file' | 'files') {
  return asyncHandler(async (req, res, next) => {
    if (req.file || (Array.isArray(req.files) && req.files.length)) return next();
    const raw = field === 'file' ? [req.body?.uploadId] : req.body?.uploadIds;
    const ids = (Array.isArray(raw) ? raw : []).filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (!ids.length) return next();
    if (ids.length > 50) throw AppError.badRequest('At most 50 files can be uploaded at once.');
    const files = ids.map((id) => stagedFile(req.user!.id, id, field));
    // A failed final call keeps the bytes, so it can be retried without uploading again.
    res.once('finish', () => ids.forEach(releaseIfStored));
    if (field === 'file') req.file = files[0];
    else req.files = files;
    next();
  });
}
