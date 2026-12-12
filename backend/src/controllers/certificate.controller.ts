import { Request, Response } from 'express';
import { asyncHandler, sendSuccess, sendCreated, AppError } from '../utils/response';
import { streamDownload } from '../utils/fileDownload';
import { recordEvent } from '../services/auditTrail.service';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import * as svc from '../services/certificate.service';

export const listMine = asyncHandler(async (req: Request, res: Response) =>
  sendSuccess(res, await svc.listCertificates({ userId: req.user!.id })),
);

// Unfiltered listing used to return EVERY certificate to any holder of the derived `read`
// flag (a Trainee included). It now returns the requester's own certificates plus, within
// their Certificates scope, other people's — or one person's, if they are in scope.
export const list = asyncHandler(async (req: Request, res: Response) => {
  const requester = { id: req.user!.id, roleNames: req.user!.roleNames, permissions: req.user!.permissions };
  const userId = req.query.userId as string | undefined;
  if (userId) {
    await svc.assertCanAccessCertificate(requester, { userId });
    return sendSuccess(res, await svc.listCertificates({ userId }));
  }
  const [mine, others] = await Promise.all([svc.listCertificates({ userId: req.user!.id }), svc.listOtherCertificates(requester)]);
  sendSuccess(res, [...mine, ...others]);
});

// R3: certificates of OTHER users the requester may view (team for a supervisor, all for
// admin / training coordinator). Route-gated on certificates:view_others; scope enforced here.
export const listOthers = asyncHandler(async (req: Request, res: Response) =>
  sendSuccess(res, await svc.listOtherCertificates({ id: req.user!.id, roleNames: req.user!.roleNames, permissions: req.user!.permissions })),
);

/**
 * Your own certificate is always visible and downloadable. Someone else's must be within
 * your Certificates scope (View Team / View All Certificates), and downloading it also
 * needs Print Certificates (before catalog v2, Print alone reached anyone's).
 */
export async function requireVisibleCertificate(req: Request, forDownload = false) {
  const cert = await svc.getCertificate(req.params.id);
  if (cert.userId === req.user!.id) return cert;
  if (!hasAnyPermission(req.user!.permissions, 'certificates', ['view_others', 'view_all'])) {
    throw AppError.forbidden('This certificate is outside your visibility scope.');
  }
  const scope = await svc.certificateViewerScope(req.user!);
  if (!scope.canSeeAll && !scope.teamUserIds.includes(cert.userId)) {
    throw AppError.forbidden('This certificate is outside your visibility scope.');
  }
  if (forDownload && !hasPermission(req.user!.permissions, 'certificates', 'print')) {
    throw AppError.forbidden('Print Certificates permission is required to download another employee’s certificate.');
  }
  return cert;
}

export const get = asyncHandler(async (req, res) => sendSuccess(res, await requireVisibleCertificate(req)));

export const download = asyncHandler(async (req, res) => {
  const cert = await requireVisibleCertificate(req, true);
  await recordEvent({ action: 'FILE_DOWNLOAD', entityType: 'Certificate', entityId: cert.id });
  await streamDownload(res, cert.filePath, `${cert.certificateNumber}.pdf`, 'application/pdf', { inline: true });
});

export const issue = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.issueForAttemptManually(req.body.attemptId, req), 'Certificate issued'),
);
