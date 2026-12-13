import { cloneTopic } from '../services/trainingTopic.service';
import { prisma } from '../config/prisma';
import * as storage from '../services/storage.service';
import { recordSignature, verifyRequestSignature } from '../services/eSignature.service';
import { buildPermissionTable, TABLE_PERMISSIONS } from '../services/permissionTable.service';
import { PRINT_DOCUMENTS } from '../services/printDocument.service';
import { listMaterials } from '../services/trainingMaterial.service';
import { getTopic } from '../services/trainingTopic.service';
import { PERMISSION_CATALOG } from '@izlearn/shared';

// Writes go through `tx` only. The base client's create would throw, so a write that
// escaped the transaction fails the test. `committed` holds what a successful transaction
// committed; a failed one commits nothing.
const committed: { audits: any[] } = { audits: [] };
jest.mock('../config/prisma', () => {
  const outside = () => { throw new Error('write outside the transaction'); };
  const tx = {
    trainingTopic: { create: jest.fn() },
    trainingMaterial: { create: jest.fn(async ({ data }: any) => ({ id: `m-${data.storedFileName}`, ...data })) },
    question: { create: jest.fn(async ({ data }: any) => ({ id: 'q-copy', ...data })) },
    tniRequirement: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => ({ id: 'tni-1', ...data })), update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn(async () => []) },
    auditTrail: { create: jest.fn() },
  };
  return { prisma: {
    trainingTopic: { findFirst: jest.fn(), count: jest.fn(async () => 4), findUnique: jest.fn(async () => null), create: jest.fn(outside) },
    trainingMaterial: { findMany: jest.fn(async () => []), create: jest.fn(outside) },
    question: { findMany: jest.fn(async () => []), create: jest.fn(outside) },
    tniRequirement: { findFirst: jest.fn(async () => null), create: jest.fn(outside), update: jest.fn(outside), updateMany: jest.fn(outside) },
    $transaction: jest.fn(async (work: (t: typeof tx) => Promise<unknown>) => {
      tx.auditTrail.create.mockClear();
      const out = await work(tx);
      committed.audits.push(...tx.auditTrail.create.mock.calls.map((c: any[]) => c[0].data));
      return out;
    }),
    __tx: tx,
  } };
});
// The print registry's renderer pulls in ESM-only packages (puppeteer); only its table helpers matter here.
jest.mock('../utils/printDocument', () => ({
  escapeHtml: (v: string) => v,
  printTable: (h: string[], rows: unknown[][]) => JSON.stringify({ h, rows }),
}));
jest.mock('../services/jobDescription.service', () => ({}));
jest.mock('../services/cv.service', () => ({}));
// Its HTML sanitiser is ESM-only; announcements are not exercised here.
jest.mock('../services/announcement.service', () => ({}));
jest.mock('../utils/pdfGenerator', () => ({}));
jest.mock('../services/certificate.service', () => ({}));
jest.mock('../services/assessment.service', () => ({}));
jest.mock('../services/storage.service', () => ({ objectExists: jest.fn(async () => true), copyObject: jest.fn(), removeObject: jest.fn(async () => undefined) }));
jest.mock('../services/eSignature.service', () => ({
  signFromRequest: jest.fn().mockResolvedValue('sig'),
  verifyRequestSignature: jest.fn(async () => ({ userId: 'author', userFullName: 'Author', meaning: 'Approved' })),
  recordSignature: jest.fn(async (_tx: unknown, _s: unknown, recordType: string, recordId: string) => ({
    signatureId: 'sig', audit: { action: 'ESIGN', entityType: recordType, entityId: recordId, newValue: { signatureId: 'sig' } },
  })),
}));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
// Loading the real module starts the e-mail queue's Redis connection, which keeps Jest from exiting.
jest.mock('../services/notification.service', () => ({ notifyCourseRevised: jest.fn(), notifyTrainingAssigned: jest.fn() }));
jest.mock('../services/trainingMaterial.service', () => ({ listMaterials: jest.fn(async () => ({ data: [] })) }));
jest.mock('../services/topicVersionHistory.service', () => ({
  listVersionHistory: jest.fn(async () => ({ data: [] })), snapshotVersion: jest.fn(),
}));
jest.mock('../services/trainingTopic.service', () => {
  const actual = jest.requireActual('../services/trainingTopic.service');
  return { ...actual, getTopic: jest.fn(async () => ({ id: 't1' })) };
});

const db = prisma as any;
const user = (permissions: Record<string, Record<string, boolean>>) => ({ id: 'me', fullName: 'Me', roleNames: [], permissions }) as any;

beforeEach(() => { jest.clearAllMocks(); committed.audits = []; });

describe('cloneTopic', () => {
  const src = { id: 'src', title: 'GMP Basics', trainingType: 'CLASSROOM', status: 'PUBLISHED', designationIds: ['d1'], topicNumber: 'SOP-1', sopNumber: 'SOP-1' };
  const req = { user: { id: 'author' } } as any;
  const tx = () => db.__tx;
  const twoFiles = [
    { filePath: 'materials/a.pdf', originalFileName: 'a.pdf', fileType: 'pdf', fileSize: 1 },
    { filePath: 'materials/b.mp4', originalFileName: 'b.mp4', fileType: 'mp4', fileSize: 2 },
  ];
  beforeEach(() => { tx().trainingTopic.create.mockImplementation(async ({ data }: any) => ({ id: 'copy', ...data })); });

  it('creates a new DRAFT, version 1, with a fresh code and no source numbers or dates', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    const out = await cloneTopic('src', {}, req);
    const data = tx().trainingTopic.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'DRAFT', currentVersion: 1, title: 'Copy of GMP Basics', topicNumber: null, sopNumber: null, effectiveDate: null });
    expect(data.topicCode).toBeTruthy();
    expect(verifyRequestSignature).toHaveBeenCalledWith(req, 'Approved');
    expect(recordSignature).toHaveBeenCalledWith(tx(), expect.anything(), 'TrainingTopic', 'src');
    expect(out.clonedFromTopicId).toBe('src');
  });

  it('commits the signature, the course, its files, questions and TNI rows with their audit rows together', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.trainingMaterial.findMany.mockResolvedValueOnce(twoFiles);
    db.question.findMany.mockResolvedValueOnce([{ questionText: 'Q', questionType: 'MCQ', options: [], correctAnswer: 'a' }]);
    await cloneTopic('src', {}, req);
    expect(committed.audits.map((a) => `${a.action} ${a.entityType}`)).toEqual([
      'ESIGN TrainingTopic', 'CREATE TrainingTopic', 'CREATE TrainingMaterial', 'CREATE TrainingMaterial', 'CREATE Question', 'CREATE TniRequirement',
    ]);
    expect(storage.removeObject).not.toHaveBeenCalled();
  });

  it('refuses before copying or signing anything when a material file is missing', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.trainingMaterial.findMany.mockResolvedValueOnce([{ filePath: 'materials/x.pdf', originalFileName: 'x.pdf' }]);
    jest.mocked(storage.objectExists).mockResolvedValueOnce(false);
    await expect(cloneTopic('src', {}, req)).rejects.toMatchObject({ statusCode: 409 });
    expect(storage.copyObject).not.toHaveBeenCalled();
    expect(verifyRequestSignature).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('wrong signature credentials refuse the clone before any file is copied', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.trainingMaterial.findMany.mockResolvedValueOnce(twoFiles);
    jest.mocked(verifyRequestSignature).mockRejectedValueOnce(Object.assign(new Error('Invalid electronic-signature credentials.'), { statusCode: 401 }));
    await expect(cloneTopic('src', {}, req)).rejects.toMatchObject({ statusCode: 401 });
    expect(storage.copyObject).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('a failed file copy deletes the files already copied and writes nothing', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.trainingMaterial.findMany.mockResolvedValueOnce(twoFiles);
    jest.mocked(storage.copyObject).mockResolvedValueOnce(undefined as never).mockRejectedValueOnce(new Error('disk full'));
    await expect(cloneTopic('src', {}, req)).rejects.toThrow('disk full');
    const copied = jest.mocked(storage.copyObject).mock.calls[0][1];
    expect(storage.removeObject).toHaveBeenCalledWith(copied);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('a failed database write rolls back and deletes every copied file, so a retry starts clean', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.trainingMaterial.findMany.mockResolvedValueOnce(twoFiles);
    db.question.findMany.mockResolvedValueOnce([{ questionText: 'Q', questionType: 'MCQ', options: [], correctAnswer: 'a' }]);
    tx().question.create.mockRejectedValueOnce(new Error('write conflict'));
    await expect(cloneTopic('src', {}, req)).rejects.toThrow('write conflict');
    const copied = jest.mocked(storage.copyObject).mock.calls.map((c) => c[1]);
    expect(copied).toHaveLength(2);
    expect(jest.mocked(storage.removeObject).mock.calls.map((c) => c[0]).sort()).toEqual([...copied].sort());
    expect(committed.audits).toEqual([]);
  });

  it('copies only active, live questions and keeps their option shuffling', async () => {
    db.trainingTopic.findFirst.mockResolvedValue(src);
    db.question.findMany.mockResolvedValueOnce([{ questionText: 'Q', questionType: 'MCQ', options: [], correctAnswer: 'a', shuffleOptions: true }]);
    await cloneTopic('src', {}, req);
    expect(db.question.findMany.mock.calls[0][0].where).toMatchObject({ isActive: { not: false }, isStaged: { not: true }, pendingRemoval: { not: true } });
    expect(tx().question.create.mock.calls[0][0].data).toMatchObject({ topicId: 'copy', topicVersion: 1, shuffleOptions: true });
  });
});

describe('table exports (GET /api/table-export/:type and the print registry)', () => {
  it('every export is governed by a real catalog Export toggle, and every print by a real Print toggle', () => {
    for (const [type, module] of Object.entries(TABLE_PERMISSIONS)) {
      const keys = PERMISSION_CATALOG.find((m) => m.module === module)?.actions.map((a) => a.key) ?? [];
      expect({ type, export: keys.includes('export') }).toEqual({ type, export: true });
      expect(PRINT_DOCUMENTS[`${type}-export`].permission).toEqual([module, 'export']);
      if (PRINT_DOCUMENTS[type]) expect({ type, print: keys.includes('print') }).toEqual({ type, print: true });
    }
  });

  it('a learner only ever gets current materials, whatever the query string says', async () => {
    await buildPermissionTable('materials', user({ materialManagement: { view: true, export: true } }), { onlyCurrent: 'false' });
    expect(jest.mocked(listMaterials).mock.calls[0][0]).toMatchObject({ onlyCurrent: true });
  });

  it('a material manager may export every version', async () => {
    await buildPermissionTable('materials', user({ materialManagement: { view: true, edit: true, export: true } }), {});
    expect(jest.mocked(listMaterials).mock.calls[0][0]).toMatchObject({ onlyCurrent: false });
  });

  it('print and export use the screen\'s status filter and the same Status labels', async () => {
    const row = (name: string, flags: object) => ({ originalFileName: name, fileType: 'pdf', version: 1, createdAt: new Date('2026-12-01T00:00:00Z'), isCurrentVersion: false, isObsolete: false, isStaged: false, ...flags });
    jest.mocked(listMaterials).mockResolvedValueOnce({ data: [
      row('live.pdf', { isCurrentVersion: true }), row('staged.pdf', { isStaged: true }), row('old.pdf', { isObsolete: true }),
    ] } as never);
    const table = await buildPermissionTable('materials', user({ materialManagement: { view: true, edit: true, export: true } }), { status: 'active' });
    expect(jest.mocked(listMaterials).mock.calls[0][0]).toMatchObject({ status: 'active' });
    expect(table.rows.map((r) => r.status)).toEqual(['Live', 'Awaiting publish', 'Archived']);
  });

  it('an unknown status filter is ignored rather than passed to the query', async () => {
    await buildPermissionTable('materials', user({ materialManagement: { view: true, edit: true, export: true } }), { status: 'bogus' });
    expect(jest.mocked(listMaterials).mock.calls[0][0].status).toBeUndefined();
  });

  it('version history management view follows exact course toggles, not the legacy write flag', async () => {
    await buildPermissionTable('version-history', user({ courseManagement: { write: true } }), { topicId: 't1' });
    expect(jest.mocked(getTopic)).toHaveBeenLastCalledWith('t1', false);
    await buildPermissionTable('version-history', user({ courseManagement: { edit: true } }), { topicId: 't1' });
    expect(jest.mocked(getTopic)).toHaveBeenLastCalledWith('t1', true);
  });
});
