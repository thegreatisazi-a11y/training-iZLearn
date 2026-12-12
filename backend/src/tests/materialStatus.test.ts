import { materialStatus, MATERIAL_STATUS_FILTERS, type MaterialStatusFilter } from '@izlearn/shared';

const findMany = jest.fn(async (_args: unknown) => []);
const findFirst = jest.fn(async (_args: unknown): Promise<unknown> => null);
jest.mock('../config/prisma', () => ({
  prisma: {
    trainingMaterial: { findMany: (a: unknown) => findMany(a), findFirst: (a: unknown) => findFirst(a), count: jest.fn(async () => 0) },
    trainingTopic: { findFirst: jest.fn(async () => null) },
  },
}));
jest.mock('../services/storage.service', () => ({}));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../services/topicVersionHistory.service', () => ({}));
jest.mock('../services/officeConvert.service', () => ({}));
jest.mock('../services/uploadPolicy.service', () => ({}));

import { attachLibraryMaterial, listMaterials, replaceMaterialFromLibrary } from '../services/trainingMaterial.service';

type Row = { isCurrentVersion: boolean; isObsolete: boolean; isStaged?: boolean };
// Every flag combination a stored material can have, including older rows with no isStaged.
const ROWS: Row[] = [];
for (const isCurrentVersion of [true, false])
  for (const isObsolete of [true, false])
    for (const isStaged of [true, false, undefined]) ROWS.push({ isCurrentVersion, isObsolete, ...(isStaged === undefined ? {} : { isStaged }) });

/** Evaluates the subset of Prisma's where syntax the status filter uses, as MongoDB would. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'AND') return (cond as object[]).every((w) => matches(row, w as Record<string, unknown>));
    if (k === 'OR') return (cond as object[]).some((w) => matches(row, w as Record<string, unknown>));
    if (cond && typeof cond === 'object' && 'not' in cond) return row[k] !== (cond as { not: unknown }).not;
    return row[k] === cond;
  });
}

async function whereFor(status: MaterialStatusFilter) {
  findMany.mockClear();
  await listMaterials({ page: 1, pageSize: 50, sortDir: 'desc', status } as never);
  const { where } = findMany.mock.calls[0][0] as { where: Record<string, unknown> };
  const { isDeleted: _d, ...rest } = where;
  return rest;
}

describe('material status', () => {
  it('reads the stored flags as one status', () => {
    expect(materialStatus({ isCurrentVersion: true, isObsolete: false, isStaged: false })).toBe('live');
    expect(materialStatus({ isCurrentVersion: false, isObsolete: false, isStaged: true })).toBe('pending');
    expect(materialStatus({ isCurrentVersion: false, isObsolete: true })).toBe('archived');
    expect(materialStatus({ isCurrentVersion: false, isObsolete: false })).toBe('archived');
  });

  it.each(MATERIAL_STATUS_FILTERS)('the "%s" list filter returns exactly the rows whose status it names', async (filter) => {
    const where = await whereFor(filter);
    const expected = (r: Row) => {
      const s = materialStatus(r);
      return filter === 'all' ? true : filter === 'active' ? s !== 'archived' : s === filter;
    };
    for (const r of ROWS) expect({ r, match: matches(r as Record<string, unknown>, where) }).toEqual({ r, match: expected(r) });
  });

  it('keeps the search filter when a status is chosen', async () => {
    findMany.mockClear();
    await listMaterials({ page: 1, pageSize: 50, sortDir: 'desc', status: 'archived', search: 'sop' } as never);
    const { where } = findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(where.AND).toBeDefined();
    expect(where.OR).toEqual(expect.arrayContaining([{ originalFileName: { contains: 'sop', mode: 'insensitive' } }]));
  });

  it.each([
    ['Archived', { isCurrentVersion: false, isObsolete: true, isStaged: false }],
    ['Awaiting publish', { isCurrentVersion: false, isObsolete: false, isStaged: true }],
  ])('a %s file cannot be attached to a course or used as a replacement', async (label, flags) => {
    const source = { id: 'src', originalFileName: 'old.pdf', filePath: 'materials/old.pdf', ...flags };
    findFirst.mockResolvedValue(source);
    await expect(attachLibraryMaterial('src', 't1', 'u1')).rejects.toThrow(`This file is ${label}.`);
    findFirst.mockReset();
    findFirst.mockResolvedValueOnce({ id: 'm1', topicId: 't1', isCurrentVersion: true, isObsolete: false, isStaged: false }).mockResolvedValueOnce(source);
    await expect(replaceMaterialFromLibrary('m1', 'src', 'u1')).rejects.toThrow(`This file is ${label}.`);
    findFirst.mockReset();
  });

  it('a Live file passes the library check', async () => {
    findFirst.mockResolvedValue({ id: 'src', originalFileName: 'sop.pdf', filePath: 'materials/sop.pdf', isCurrentVersion: true, isObsolete: false, isStaged: false });
    // Gets past the status check to the next one (the course lookup, mocked as missing).
    await expect(attachLibraryMaterial('src', 't1', 'u1')).rejects.toThrow('Training course not found');
    findFirst.mockReset();
  });

  it('sorting by Status puts Live, then Awaiting publish, then Archived', async () => {
    findMany.mockClear();
    await listMaterials({ page: 1, pageSize: 50, sortBy: 'status', sortDir: 'desc' } as never);
    const { orderBy } = findMany.mock.calls[0][0] as { orderBy: Record<string, string>[] };
    const rank = (r: Row) => [r.isCurrentVersion ? 1 : 0, r.isStaged ? 1 : 0];
    const sample: Row[] = [
      { isCurrentVersion: false, isObsolete: true }, { isCurrentVersion: false, isObsolete: false, isStaged: true }, { isCurrentVersion: true, isObsolete: false },
    ];
    expect(orderBy.slice(0, 2)).toEqual([{ isCurrentVersion: 'desc' }, { isStaged: 'desc' }]);
    const sorted = [...sample].sort((a, b) => { const [a1, a2] = rank(a); const [b1, b2] = rank(b); return b1 - a1 || b2 - a2; });
    expect(sorted.map((r) => materialStatus(r))).toEqual(['live', 'pending', 'archived']);
  });
});
