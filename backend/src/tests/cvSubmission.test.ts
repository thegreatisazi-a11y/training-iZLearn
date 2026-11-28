import { Prisma } from '@prisma/client';
import { cvVersionLabel, missingCvSections, upsertCvSchema } from '@izlearn/shared';
import { prisma } from '../config/prisma';
import { getMyCV, getMyCvHistory, upsertMyCV } from '../services/cv.service';
import { notifyCvSubmitted } from '../services/notification.service';

jest.mock('../config/prisma', () => ({ prisma: {
  curriculumVitae: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  auditTrail: { findMany: jest.fn() }, user: { findFirst: jest.fn() },
  department: { findFirst: jest.fn() }, designationMaster: { findMany: jest.fn() },
} }));
jest.mock('../services/notification.service', () => ({ notifyCvSubmitted: jest.fn().mockResolvedValue(undefined), notifyCvReviewed: jest.fn() }));
const db = prisma as any;
const complete = () => ({
  languages: [{ language: 'English' }], qualifications: [{ degree: 'BSc' }], currentRole: 'Operator',
  experienceNotApplicable: true, trainingsNotApplicable: true, publicationsNotApplicable: true,
});
let stored: any;
beforeEach(() => {
  jest.clearAllMocks(); stored = null;
  db.curriculumVitae.findFirst.mockImplementation(async () => stored && { ...stored });
  db.curriculumVitae.create.mockImplementation(async ({ data }: any) => (stored = { id: 'cv', updatedAt: new Date('2026-11-28T06:00:00Z'), ...data }));
  db.curriculumVitae.update.mockImplementation(async ({ data }: any) => (stored = { ...stored, ...data, updatedAt: new Date() }));
  db.auditTrail.findMany.mockResolvedValue([]);
  db.user.findFirst.mockImplementation(async ({ where }: any) => where.id === 'owner'
    ? { id: 'owner', fullName: 'Employee', employeeId: 'E1', departmentId: 'dept', supervisorId: 'supervisor' }
    : { fullName: where.id === 'supervisor' ? 'Review Supervisor' : 'Actual Reviewer' });
  db.department.findFirst.mockResolvedValue({ name: 'QA' });
  db.designationMaster.findMany.mockResolvedValue([]);
});

it('saves incomplete drafts repeatedly without increasing a version; first submission is v1', async () => {
  expect((await upsertMyCV('owner', { currentRole: 'Draft role', status: 'DRAFT' })).version).toBe(0);
  expect((await upsertMyCV('owner', { ...complete(), status: 'DRAFT' })).version).toBe(0);
  expect((await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' })).version).toBe(1);
  expect(notifyCvSubmitted).toHaveBeenCalledTimes(1);
});

it('creates a direct first submission as v1 and treats a duplicate submission as a no-op', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  expect((await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' })).version).toBe(1);
  expect(db.curriculumVitae.update).not.toHaveBeenCalled();
  expect(notifyCvSubmitted).toHaveBeenCalledTimes(1);
});

it('keeps the submitted version through draft edits and advances on resubmission only', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  stored.status = 'REJECTED'; stored.reviewComment = 'Update role';
  const changed = { ...complete(), currentRole: 'Senior Operator' };
  const draft = await upsertMyCV('owner', { ...changed, status: 'DRAFT' });
  expect(draft).toMatchObject({ version: 1, status: 'DRAFT', reviewedBy: null, reviewedAt: null, reviewComment: null });
  expect((await upsertMyCV('owner', { ...changed, status: 'SUBMITTED' })).version).toBe(2);
});

it('does not save unchanged content or withdraw an unchanged submitted CV', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  expect((await upsertMyCV('owner', { ...complete(), status: 'DRAFT' })).status).toBe('SUBMITTED');
  expect(db.curriculumVitae.update).not.toHaveBeenCalled();
});

it('preserves existing version numbering, including legacy records with no version field', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  stored.version = 7; stored.status = 'DRAFT';
  expect((await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' })).version).toBe(8);
  stored.version = null; stored.status = 'REJECTED';
  expect((await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' })).version).toBe(2);
});

it('rejects incomplete submissions at schema and service boundaries without writing or notifying', async () => {
  const input = { languages: [{ language: '   ' }], currentRole: ' ', status: 'SUBMITTED' as const };
  expect(upsertCvSchema.safeParse(input).success).toBe(false);
  await expect(upsertMyCV('owner', input)).rejects.toThrow('Complete all sections');
  expect(db.curriculumVitae.create).not.toHaveBeenCalled();
  expect(db.curriculumVitae.update).not.toHaveBeenCalled();
  expect(notifyCvSubmitted).not.toHaveBeenCalled();
});

it('accepts legacy languages and explicit Not Applicable sections', () => {
  expect(missingCvSections({ ...complete(), languages: [], languagesKnown: 'English' })).toEqual([]);
  expect(upsertCvSchema.safeParse({ ...complete(), status: 'SUBMITTED' }).success).toBe(true);
});

it('reports a stale concurrent save instead of overwriting another update', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'DRAFT' });
  db.curriculumVitae.update.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('Stale save', { code: 'P2025', clientVersion: 'test' }));
  await expect(upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' })).rejects.toMatchObject({ statusCode: 409 });
  expect(db.curriculumVitae.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'cv', updatedAt: stored.updatedAt } }));
  expect(notifyCvSubmitted).not.toHaveBeenCalled();
});

it('keeps submitted snapshots in history rather than later draft edits with the same version', async () => {
  const original = await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  stored = { ...original, status: 'DRAFT', currentRole: 'Unsubmitted change' };
  db.auditTrail.findMany.mockResolvedValue([
    { timestamp: new Date(), oldValue: stored, newValue: { ...stored, currentRole: 'Another draft' } },
    { timestamp: new Date(), oldValue: original, newValue: stored },
  ]);
  const history = await getMyCvHistory('owner');
  expect(history.versions).toHaveLength(1);
  expect(history.versions[0]).toMatchObject({ version: 1, cv: { currentRole: 'Operator', status: 'SUBMITTED' } });
});

it('does not put never-submitted drafts in formal version history', async () => {
  await upsertMyCV('owner', { currentRole: 'Draft role', status: 'DRAFT' });
  db.auditTrail.findMany.mockResolvedValue([{ timestamp: new Date(), newValue: stored, oldValue: null }]);
  expect((await getMyCvHistory('owner')).versions).toEqual([]);
  expect(cvVersionLabel(stored)).toBe('Not submitted yet');
  expect(cvVersionLabel({ version: 2, status: 'DRAFT' })).toBe('Draft (last version: v2)');
});

it('returns the current supervisor and actual reviewer names for submission status', async () => {
  await upsertMyCV('owner', { ...complete(), status: 'SUBMITTED' });
  stored.reviewedBy = 'reviewer';
  const result = await getMyCV('owner');
  expect(result.header.supervisorName).toBe('Review Supervisor');
  expect(result.cv?.reviewedByName).toBe('Actual Reviewer');
});
