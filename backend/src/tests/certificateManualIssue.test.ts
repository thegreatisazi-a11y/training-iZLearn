import { prisma } from '../config/prisma';
import { issueForAttemptManually } from '../services/certificate.service';
import { signFromRequest } from '../services/eSignature.service';
import { assertInTeamScope } from '../utils/dataScope';
import { AppError } from '../utils/response';

// F1 (test report 12-Dec-2026): a Trainee issued a certificate for someone else's attempt,
// because the manual-issue route checked only the toggle — no scope, no e-signature.

jest.mock('../config/prisma', () => ({ prisma: {
  assessmentAttempt: { findUnique: jest.fn() },
  certificate: { findFirst: jest.fn(), create: jest.fn() },
  auditTrail: { create: jest.fn() },
} }));
jest.mock('../services/eSignature.service', () => ({ signFromRequest: jest.fn() }));
jest.mock('../utils/dataScope', () => ({ ...jest.requireActual('../utils/dataScope'), assertInTeamScope: jest.fn() }));
jest.mock('../utils/pdfGenerator', () => ({ renderPdfFromHtml: jest.fn() }));

const db = prisma as any;
const req = (userId = 'issuer') => ({ user: { id: userId, roleNames: [], permissions: {} }, body: { reasonForChange: 'Re-issue after a failed render' } }) as any;

beforeEach(() => {
  jest.clearAllMocks();
  db.assessmentAttempt.findUnique.mockResolvedValue({ id: 'att', userId: 'learner', isPassed: true });
  db.certificate.findFirst.mockResolvedValue(null);
  (assertInTeamScope as jest.Mock).mockResolvedValue(undefined);
  (signFromRequest as jest.Mock).mockResolvedValue('sig-1');
});

it('refuses an attempt outside the issuer\'s Certificates scope, before signing', async () => {
  (assertInTeamScope as jest.Mock).mockRejectedValue(AppError.forbidden('This employee is outside your Certificates scope.'));
  await expect(issueForAttemptManually('att', req())).rejects.toMatchObject({ statusCode: 403 });
  expect(assertInTeamScope).toHaveBeenCalledWith(expect.objectContaining({ id: 'issuer' }), 'certificates', 'learner', 'view_others', expect.any(String));
  expect(signFromRequest).not.toHaveBeenCalled();
  expect(db.certificate.create).not.toHaveBeenCalled();
});

it('refuses your own attempt', async () => {
  await expect(issueForAttemptManually('att', req('learner'))).rejects.toMatchObject({ statusCode: 403 });
  expect(db.certificate.create).not.toHaveBeenCalled();
});

it('refuses a failed attempt and an unknown attempt', async () => {
  db.assessmentAttempt.findUnique.mockResolvedValueOnce({ id: 'att', userId: 'learner', isPassed: false });
  await expect(issueForAttemptManually('att', req())).rejects.toMatchObject({ statusCode: 400 });
  db.assessmentAttempt.findUnique.mockResolvedValueOnce(null);
  await expect(issueForAttemptManually('att', req())).rejects.toMatchObject({ statusCode: 404 });
});

it('requires an e-signature: a refused signature issues nothing', async () => {
  (signFromRequest as jest.Mock).mockRejectedValue(AppError.badRequest('An electronic signature (username + signature password) is required for this action.'));
  await expect(issueForAttemptManually('att', req())).rejects.toMatchObject({ statusCode: 400 });
  expect(signFromRequest).toHaveBeenCalledWith(expect.anything(), 'AssessmentAttempt', 'att', 'Approved');
  expect(db.certificate.create).not.toHaveBeenCalled();
});

it('returns an existing certificate without signing again', async () => {
  db.certificate.findFirst.mockResolvedValue({ id: 'cert', attemptId: 'att' });
  await expect(issueForAttemptManually('att', req())).resolves.toMatchObject({ id: 'cert' });
  expect(signFromRequest).not.toHaveBeenCalled();
});
