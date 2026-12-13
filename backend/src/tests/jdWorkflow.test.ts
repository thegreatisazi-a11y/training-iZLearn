import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import { JD_WORKFLOW_LABELS, jdWorkflowStatus } from '@izlearn/shared';
import { prisma } from '../config/prisma';
import { acknowledgeJD, assignJDFromTemplate, checkExistingJDAssignment, getJDForPrint, getTemplateForPrint, getTemplateHistory, listJDs, reviseJDFromHistory, transitionJD, updateJD, updateTemplate } from '../services/jobDescription.service';
import { notifyJdDecision } from '../services/notification.service';
import { signFromRequest } from '../services/eSignature.service';
import { auditedTransaction } from '../middlewares/auditTrail.middleware';

jest.mock('../config/prisma', () => ({ prisma: {
  jobDescription: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  jDTemplate: { findFirst: jest.fn(), update: jest.fn() }, auditTrail: { findMany: jest.fn() },
  user: { findMany: jest.fn(), findFirst: jest.fn() }, department: { findMany: jest.fn(), findFirst: jest.fn() }, designationMaster: { findMany: jest.fn(), findFirst: jest.fn() },
} }));
// These tests exercise lifecycle/authorization; the sanitizer is not under test.
jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (html: string) => html } }));
jest.mock('../services/eSignature.service', () => ({ signFromRequest: jest.fn(async () => 'signature') }));
jest.mock('../services/notification.service', () => ({ notifyJdPendingApproval: jest.fn(), notifyJdDecision: jest.fn(async () => undefined) }));
jest.mock('../middlewares/auditTrail.middleware', () => ({ auditedTransaction: jest.fn(async (_p, work) => (await work(prisma)).result) }));
const db = prisma as any;
let records: any[];
let template: any; let auditRows: any[];
const people = [{ id: 'employee', fullName: 'Employee', employeeId: 'E1', supervisorId: 'manager' }, { id: 'employee2', fullName: 'Second Employee', supervisorId: 'manager' }, { id: 'employee3', fullName: 'Third Employee', supervisorId: 'manager' }, { id: 'other', fullName: 'Other Employee', supervisorId: 'someone-else' }, { id: 'manager', fullName: 'Manager' }].map((person) => ({ ...person, isDeleted: false }));
const row = (id: string, version: number, extra = {}) => ({
  id, userId: 'employee', title: `JD ${id}`, content: `<p>Content ${id}</p>`, departmentId: 'dept', functionalRoleId: 'fr', roleId: null,
  sourceTemplateId: 'template', parentJdId: null, version, status: 'APPROVED', assignedBy: 'manager', approvedBy: 'manager', createdBy: 'manager',
  assignedAt: new Date('2026-11-01'), createdAt: new Date(2026, 10, version), updatedAt: new Date(2026, 10, version), acknowledgedAt: null, isDeleted: false,
  ...extra,
});
function matches(record: any, where: any = {}): boolean {
  return Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'AND') return value.every((part: any) => matches(record, part));
    if (key === 'OR') return value.some((part: any) => matches(record, part));
    if (value instanceof Date) return record[key]?.getTime() === value.getTime();
    if (value && typeof value === 'object') {
      if ('in' in value) return value.in.includes(record[key]);
      if ('not' in value) return value.not === null ? record[key] != null : record[key] !== value.not;
      if ('isSet' in value) return (record[key] !== undefined) === value.isSet;
      if ('contains' in value) return String(record[key] ?? '').toLowerCase().includes(value.contains.toLowerCase());
    }
    return record[key] === value;
  });
}
const request = (assign = true, id = 'manager') => ({ user: { id, permissions: { jobDescription: { view: true, assign }, jdTemplates: { view: true } } } }) as unknown as Request;
beforeEach(() => {
  jest.clearAllMocks(); records = [];
  template = { id: 'template', version: 1, title: 'Master JD', content: '<p>Original template</p>', functionalRoleId: '11111111-1111-4111-8111-111111111111', departmentId: 'dept', isDeleted: false, updatedAt: new Date('2026-11-01') };
  auditRows = [];
  db.jDTemplate.findFirst.mockImplementation(async ({ where }: any) => template && matches(template, where) ? { ...template } : null);
  db.jDTemplate.update.mockImplementation(async ({ data }: any) => { const previous = { ...template }; template = { ...template, ...data, updatedAt: new Date() }; auditRows.unshift({ oldValue: previous, newValue: { ...template }, timestamp: template.updatedAt }); return { ...template }; });
  db.auditTrail.findMany.mockImplementation(async () => auditRows);
  jest.mocked(notifyJdDecision).mockResolvedValue(undefined as never);
  db.jobDescription.findFirst.mockImplementation(async ({ where }: any) => records.find((r) => matches(r, where)) ?? null);
  db.jobDescription.findMany.mockImplementation(async ({ where, skip = 0, take }: any) => records.filter((r) => matches(r, where)).slice(skip, take === undefined ? undefined : skip + take).map((r) => ({ ...r })));
  db.jobDescription.count.mockImplementation(async ({ where }: any) => records.filter((r) => matches(r, where)).length);
  db.jobDescription.updateMany.mockImplementation(async ({ where, data }: any) => {
    const found = records.filter((r) => matches(r, where)); found.forEach((r) => Object.assign(r, data)); return { count: found.length };
  });
  db.jobDescription.update.mockImplementation(async ({ where, data }: any) => Object.assign(records.find((r) => matches(r, where)), data));
  db.jobDescription.create.mockImplementation(async ({ data }: any) => { const created = row(`new-${records.length}`, data.version, { acknowledgedAt: null, acknowledgementComment: null, acknowledgementSignatureId: null, ...data }); records.push(created); return created; });
  db.user.findFirst.mockImplementation(async ({ where }: any) => people.find((person) => matches(person, where)) ?? null);
  db.user.findMany.mockImplementation(async ({ where }: any) => people.filter((person) => matches(person, where)));
  db.department.findMany.mockResolvedValue([{ id: 'dept', name: 'QA' }]);
  db.designationMaster.findMany.mockResolvedValue([{ id: 'fr', displayName: 'Operator' }]);
  db.department.findFirst.mockResolvedValue({ name: 'QA' });
  db.designationMaster.findFirst.mockResolvedValue({ displayName: 'Operator' });
});

it.each([
  [{ status: 'APPROVED' }, 'AWAITING_ACKNOWLEDGEMENT'],
  [{ status: 'APPROVED', acknowledgedAt: new Date() }, 'ACKNOWLEDGED'],
  [{ status: 'REJECTED' }, 'RETURNED'],
  [{ status: 'OBSOLETE', acknowledgedAt: new Date(), superseded: true }, 'SUPERSEDED'],
  [{ status: 'OBSOLETE', acknowledgedAt: new Date() }, 'WITHDRAWN'],
] as const)('uses one workflow status for %j', (input, expected) => expect(jdWorkflowStatus(input)).toBe(expected));

it('filters before pagination, counts every scoped record, and keeps returned JDs in the current list', async () => {
  records = Array.from({ length: 60 }, (_, n) => row(`pending-${n}`, 1, { acknowledgedAt: n % 2 ? undefined : null }));
  records.push(row('ack', 1, { acknowledgedAt: new Date() }), row('returned', 1, { status: 'REJECTED', acknowledgementComment: 'Please correct' }), row('old', 1, { status: 'OBSOLETE' }), row('other-team', 1, { userId: 'other' }));
  const q = { page: 2, pageSize: 20, sortDir: 'desc' as const, status: 'awaiting', includeInactive: false };
  const result = await listJDs(q, request().user!);
  expect(result.data).toHaveLength(20); expect(result.total).toBe(60);
  expect(result.counts).toEqual({ awaiting: 60, acknowledged: 1, returned: 1, history: 1 });
  const current = await listJDs({ ...q, page: 1, pageSize: 100, status: 'current' }, request().user!);
  expect(current.data.some((r) => r.id === 'returned' && r.workflowStatus === 'RETURNED')).toBe(true);
  expect(current.data.some((r) => r.id === 'old' || r.userId === 'other')).toBe(false);
  const returned = await listJDs({ ...q, page: 1, status: 'returned' }, request().user!);
  expect(returned.data.map((r) => r.id)).toEqual(['returned']);
});

it('distinguishes superseded and withdrawn history and provides acknowledgement metadata for printing', async () => {
  records = [row('old', 1, { status: 'OBSOLETE', acknowledgedAt: new Date() }), row('latest', 2, { parentJdId: 'old' }), row('withdrawn', 1, { status: 'OBSOLETE', sourceTemplateId: 'another-template' })];
  const result = await listJDs({ page: 1, pageSize: 20, sortDir: 'desc', status: 'history', includeInactive: false }, request().user!);
  expect(result.data.map((r) => r.workflowStatus)).toEqual(['SUPERSEDED', 'WITHDRAWN']);
  const printed = await getJDForPrint({ id: 'old' }, request().user!);
  expect(JD_WORKFLOW_LABELS[printed.workflowStatus]).toBe('Superseded');
  expect(printed.employeeName).toBe('Employee'); expect(printed.acknowledgedAt).toBeTruthy();
});

it('rejects legacy Reactivate requests before recording a signature or changing history', async () => {
  records = [row('old', 1, { status: 'OBSOLETE' })];
  await expect(transitionJD('old', { action: 'REACTIVATE' }, request())).rejects.toMatchObject({ statusCode: 409 });
  expect(signFromRequest).not.toHaveBeenCalled(); expect(db.jobDescription.update).not.toHaveBeenCalled();
});

it('restores historical content as the next latest revision, preserving old content and clearing acknowledgement', async () => {
  records = [row('v1', 1, { status: 'OBSOLETE', acknowledgedAt: new Date(), acknowledgementSignatureId: 'old-signature' }), row('v3', 3, { parentJdId: 'v1', acknowledgedAt: new Date() })];
  const next = await reviseJDFromHistory('v1', { reasonForChange: 'Restore prior responsibilities' }, request());
  expect(next).toMatchObject({ version: 4, parentJdId: 'v3', content: '<p>Content v1</p>', status: 'APPROVED', acknowledgedAt: null, acknowledgementSignatureId: null, assignedBy: 'manager' });
  expect(records.find((r) => r.id === 'v1')).toMatchObject({ status: 'OBSOLETE', content: '<p>Content v1</p>', acknowledgementSignatureId: 'old-signature' });
  expect(records.find((r) => r.id === 'v3')!.status).toBe('OBSOLETE');
  expect(auditedTransaction).toHaveBeenCalledTimes(1);
});

it('reissues a withdrawn latest version by creating a new row, never reactivating the old one', async () => {
  records = [row('withdrawn', 5, { status: 'OBSOLETE' })];
  const next = await reviseJDFromHistory('withdrawn', { reasonForChange: 'Resume this assignment' }, request());
  expect(next.version).toBe(6); expect(next.parentJdId).toBe('withdrawn');
  expect(records[0].status).toBe('OBSOLETE');
});

it('blocks historical reissue and assigned edits without Assign permission, before signing', async () => {
  records = [row('old', 1, { status: 'OBSOLETE' }), row('live', 2)];
  await expect(reviseJDFromHistory('old', { reasonForChange: 'Restore record' }, request(false))).rejects.toMatchObject({ statusCode: 403 });
  await expect(updateJD('live', { title: 'Changed', reasonForChange: 'Change responsibilities' }, request(false))).rejects.toMatchObject({ statusCode: 403 });
  await expect(transitionJD('live', { action: 'OBSOLETE' }, request(false))).rejects.toMatchObject({ statusCode: 403 });
  expect(signFromRequest).not.toHaveBeenCalled();
});

it('prevents assigning a historical revision to another supervisor’s employee', async () => {
  records = [row('old', 1, { status: 'OBSOLETE', userId: 'other' })];
  await expect(reviseJDFromHistory('old', { reasonForChange: 'Restore record' }, request())).rejects.toMatchObject({ statusCode: 403 });
  expect(signFromRequest).not.toHaveBeenCalled();
});

it('does not create a duplicate revision when the latest version changed concurrently', async () => {
  records = [row('old', 1, { status: 'OBSOLETE' }), row('latest', 2)];
  db.jobDescription.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(reviseJDFromHistory('old', { reasonForChange: 'Restore record' }, request())).rejects.toMatchObject({ statusCode: 409 });
  expect(db.jobDescription.create).not.toHaveBeenCalled();
});

it('does not let an employee respond again to a returned JD before it is reissued', async () => {
  records = [row('returned', 1, { status: 'REJECTED' })];
  await expect(acknowledgeJD('returned', { decision: 'APPROVE', acknowledgementText: 'I acknowledge/accept the assigned responsibilities.' }, request(false, 'employee'))).rejects.toMatchObject({ statusCode: 409 });
  expect(signFromRequest).not.toHaveBeenCalled();
});

it('requires a return comment before signing an employee response', async () => {
  records = [row('pending', 1)];
  await expect(acknowledgeJD('pending', { decision: 'REJECT', comment: '  ' }, request(false, 'employee'))).rejects.toMatchObject({ statusCode: 400 });
  expect(signFromRequest).not.toHaveBeenCalled();
});

const templateInput = (saveMode: 'TEMPLATE_ONLY' | 'ISSUE_REVISIONS' = 'TEMPLATE_ONLY') => ({
  functionalRoleId: '11111111-1111-4111-8111-111111111111', title: 'New master', content: '<p>Updated template</p>',
  reasonForChange: 'Update responsibilities', expectedVersion: 1, saveMode,
});
const editor = (assign = true) => { const req = request(assign); (req.user!.permissions as any).jdTemplates.edit = true; return req; };

it('saves a template version for future assignments without touching current or returned employee JDs', async () => {
  records = [row('live', 2), row('returned', 2, { status: 'REJECTED' })];
  const result = await updateTemplate('template', templateInput(), editor(false));
  expect(result).toMatchObject({ version: 2, issuedCount: 0, failedCount: 0 });
  expect(db.jobDescription.findMany).not.toHaveBeenCalled(); expect(db.jobDescription.create).not.toHaveBeenCalled();
  expect(records.map((r) => r.status)).toEqual(['APPROVED', 'REJECTED']);
});

it('requires both Edit and Assign to save and issue, before signing or updating a template', async () => {
  await expect(updateTemplate('template', templateInput('ISSUE_REVISIONS'), editor(false))).rejects.toMatchObject({ statusCode: 403 });
  await expect(updateTemplate('template', templateInput('ISSUE_REVISIONS'), request())).rejects.toMatchObject({ statusCode: 403 });
  expect(signFromRequest).not.toHaveBeenCalled(); expect(db.jDTemplate.update).not.toHaveBeenCalled();
});

it('revises current awaiting, acknowledged and returned copies within scope, preserving history and excluding withdrawn/superseded copies', async () => {
  records = [row('pending', 2), row('ack', 4, { userId: 'employee2', acknowledgedAt: new Date() }), row('returned', 2, { userId: 'employee3', status: 'REJECTED', acknowledgementComment: 'Correct responsibilities' }), row('old-returned', 1, { userId: 'employee3', status: 'REJECTED' }), row('old', 1, { status: 'OBSOLETE' }), row('withdrawn', 1, { userId: 'employee2', sourceTemplateId: 'template', status: 'OBSOLETE' }), row('other-team', 1, { userId: 'other' })];
  const result = await updateTemplate('template', templateInput('ISSUE_REVISIONS'), editor());
  expect(result).toMatchObject({ version: 2, issuedCount: 3, failedCount: 0 });
  expect(records.find((r) => r.id === 'returned')).toMatchObject({ status: 'OBSOLETE', acknowledgementComment: 'Correct responsibilities' });
  expect(records.find((r) => r.id === 'old-returned')!.status).toBe('REJECTED');
  expect(records.find((r) => r.id === 'withdrawn')!.status).toBe('OBSOLETE');
  expect(records.find((r) => r.id === 'other-team')!.status).toBe('APPROVED');
  const issued = records.filter((r) => r.parentJdId);
  expect(issued.map((r) => r.version)).toEqual([3, 5, 3]);
  expect(issued.find((r) => r.parentJdId === 'returned')).toMatchObject({ status: 'APPROVED', acknowledgedAt: null, acknowledgementComment: null, acknowledgementSignatureId: null });
  expect(issued.every((r) => r.content === '<p>Updated template</p>' && !r.acknowledgedAt)).toBe(true);
});

it('reports partial issuance failure without falsely counting a failed JD as issued', async () => {
  records = [row('pending', 2), row('failed', 4, { userId: 'employee2' })];
  db.jobDescription.updateMany.mockImplementation(async ({ where, data }: any) => {
    if (where.id === 'failed') return { count: 0 };
    const record = records.find((r) => matches(r, where)); if (!record) return { count: 0 }; Object.assign(record, data); return { count: 1 };
  });
  const result = await updateTemplate('template', templateInput('ISSUE_REVISIONS'), editor());
  expect(result).toMatchObject({ issuedCount: 1, failedCount: 1 });
  expect(records.find((r) => r.id === 'failed')!.status).toBe('APPROVED');
});

it('reports notification failure separately after a JD revision was successfully issued', async () => {
  records = [row('pending', 2)]; jest.mocked(notifyJdDecision).mockRejectedValueOnce(new Error('Queue unavailable'));
  expect(await updateTemplate('template', templateInput('ISSUE_REVISIONS'), editor())).toMatchObject({ issuedCount: 1, failedCount: 0, notificationFailedCount: 1 });
});

it('rejects a stale template save before signing, so replaying a saved update cannot issue duplicates', async () => {
  template.version = 2;
  await expect(updateTemplate('template', templateInput('ISSUE_REVISIONS'), editor())).rejects.toMatchObject({ statusCode: 409 });
  expect(signFromRequest).not.toHaveBeenCalled(); expect(db.jobDescription.create).not.toHaveBeenCalled();
});

it('preserves template v1 content and prints that exact historical version after later updates', async () => {
  await updateTemplate('template', templateInput(), editor(false));
  await updateTemplate('template', { ...templateInput(), title: 'Latest master', content: '<p>Latest template</p>', expectedVersion: 2 }, editor(false));
  const history = await getTemplateHistory('template');
  expect(history.map((r) => r.version)).toEqual([3, 2, 1]);
  const old = await getTemplateForPrint('template', 1, request().user!);
  expect(old).toMatchObject({ version: 1, title: 'Master JD', content: '<p>Original template</p>', departmentName: 'QA' });
  expect(await getTemplateForPrint('template', undefined, request().user!)).toMatchObject({ version: 3, content: '<p>Latest template</p>' });
});

it('requires template viewing rights for printing, and rejects invalid or nonexistent historical versions', async () => {
  const req = request(); (req.user!.permissions as any).jdTemplates = { view: false, print: true, export: true };
  await expect(getTemplateForPrint('template', 1, req.user!)).rejects.toMatchObject({ statusCode: 403 });
  await expect(getTemplateForPrint('template', 0, request().user!)).rejects.toMatchObject({ statusCode: 400 });
  await expect(getTemplateForPrint('template', 20, request().user!)).rejects.toMatchObject({ statusCode: 404 });
});

it('treats legacy templates without a version as v1 and preserves that baseline on first edit', async () => {
  template.version = undefined;
  await updateTemplate('template', templateInput(), editor(false));
  expect((await getTemplateHistory('template')).map((r) => r.version)).toEqual([2, 1]);
});

describe('seeing a JD is not changing it', () => {
  // A supervisor with View All JDs sees everyone's JD but may change only their direct reports'.
  const seesAll = (assignAll = false) => {
    const req = request(); Object.assign((req.user!.permissions as any).jobDescription, { view_all: true, assign_all: assignAll }); return req;
  };

  it('lists every JD but marks only direct reports\' JDs as changeable', async () => {
    records = [row('mine', 1), row('theirs', 1, { userId: 'other' })];
    const result = await listJDs({ page: 1, pageSize: 20, sortDir: 'desc', status: 'current', includeInactive: false }, seesAll().user!);
    const byId = Object.fromEntries(result.data.map((jd: any) => [jd.id, jd.canManage]));
    expect(byId).toEqual({ mine: true, theirs: false });
    const all = await listJDs({ page: 1, pageSize: 20, sortDir: 'desc', status: 'current', includeInactive: false }, seesAll(true).user!);
    expect(all.data.every((jd: any) => jd.canManage)).toBe(true);
  });

  it('refuses to revise or withdraw a JD outside the team without Assign / Revise / Withdraw All JDs', async () => {
    records = [row('theirs', 1, { userId: 'other' })];
    await expect(updateJD('theirs', { title: 'Changed', reasonForChange: 'Change responsibilities' }, seesAll())).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('direct reports') });
    await expect(transitionJD('theirs', { action: 'OBSOLETE' }, seesAll())).rejects.toMatchObject({ statusCode: 403 });
    expect(signFromRequest).not.toHaveBeenCalled();
    await expect(transitionJD('theirs', { action: 'OBSOLETE' }, seesAll(true))).resolves.toBeDefined();
  });

  it('issues a template update only to JDs the editor may change', async () => {
    records = [row('mine', 2), row('theirs', 2, { userId: 'other' })];
    const req = seesAll(); (req.user!.permissions as any).jdTemplates.edit = true;
    expect(await updateTemplate('template', templateInput('ISSUE_REVISIONS'), req)).toMatchObject({ issuedCount: 1 });
    expect(records.find((r) => r.id === 'theirs')!.status).toBe('APPROVED');
  });
});

it('finds an existing employee/template assignment and blocks a second v1 before signing', async () => {
  records = [row('existing', 3, { content: '<p>Employee-specific wording</p>' })];
  expect((await checkExistingJDAssignment('employee', 'template', request())).existing).toMatchObject({ id: 'existing', version: 3, content: '<p>Employee-specific wording</p>', userFullName: 'Employee' });
  await expect(assignJDFromTemplate({ userId: 'employee', templateId: 'template', title: 'Master', content: 'Master' }, request())).rejects.toMatchObject({ statusCode: 409 });
  expect(signFromRequest).not.toHaveBeenCalled(); expect(db.jobDescription.create).not.toHaveBeenCalled();
});

it('starts a different template assignment at v1 and gives concurrent first assignments the same unique root ID', async () => {
  records = [row('unrelated', 3, { sourceTemplateId: 'different-template' })];
  const input = { userId: 'employee', templateId: 'template', title: 'Master', content: 'Master' };
  const assigned = await assignJDFromTemplate(input, request());
  expect(assigned.version).toBe(1); expect(records[0].status).toBe('APPROVED');
  const root = db.jobDescription.create.mock.calls[0][0].data.id;
  expect(root).toMatch(/^[0-9a-f-]{14}5[0-9a-f-]+$/);
  records = []; db.jobDescription.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('Duplicate', { code: 'P2002', clientVersion: 'test' }));
  await expect(assignJDFromTemplate(input, request())).rejects.toMatchObject({ statusCode: 409 });
  expect(db.jobDescription.create.mock.calls[1][0].data.id).toBe(root);
});

it('continues above the highest historical version even when old assignment code restarted the current copy at v1', async () => {
  records = [row('old-v5', 5, { status: 'OBSOLETE' }), row('restarted-v1', 1)];
  expect((await checkExistingJDAssignment('employee', 'template', request())).existing?.nextVersion).toBe(6);
  const revised = await updateJD('restarted-v1', { title: 'Revised', reasonForChange: 'Continue existing history' }, request());
  expect(revised.version).toBe(6);
});
