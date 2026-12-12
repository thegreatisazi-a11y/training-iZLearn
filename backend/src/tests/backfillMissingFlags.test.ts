import type { PrismaClient } from '@prisma/client';
import { backfillMissingFlags } from '../../prisma/backfillMissingFlags';

// F3 (test report 12-Dec-2026): 62 of 131 live questions had no `isStaged`, and MongoDB's
// `{ isStaged: false }` does not match a missing field, so TRN-2026-0025 could not start.

describe('backfillMissingFlags', () => {
  let missing: Record<string, string[]>; let client: any;
  beforeEach(() => {
    missing = { 'Question.isStaged': ['q1', 'q2'], 'TrainingMaterial.isCurrentVersion': ['m9'] };
    client = {
      $runCommandRaw: jest.fn(async (cmd: any) => {
        if (cmd.find) {
          const field = Object.keys(cmd.filter)[0];
          return { cursor: { firstBatch: (missing[`${cmd.find}.${field}`] ?? []).map((_id) => ({ _id })) } };
        }
        const field = Object.keys(cmd.updates[0].q)[0];
        delete missing[`${cmd.update}.${field}`];
        return { n: 2 };
      }),
      auditTrail: { create: jest.fn() },
    };
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('sets a missing false-default flag to false, only where missing, and audits the record ids', async () => {
    await backfillMissingFlags(client as PrismaClient);
    const updates = client.$runCommandRaw.mock.calls.map((c: any[]) => c[0]).filter((c: any) => c.update);
    expect(updates).toEqual([{ update: 'Question', updates: [{ q: { isStaged: { $exists: false } }, u: { $set: { isStaged: false } }, multi: true }] }]);
    expect(client.auditTrail.create).toHaveBeenCalledTimes(1);
    expect(client.auditTrail.create.mock.calls[0][0].data).toMatchObject({
      userId: 'SYSTEM', entityType: 'Question', oldValue: { field: 'isStaged', recordIds: ['q1', 'q2'] }, newValue: { value: false, count: 2 },
    });
  });

  it('never guesses a true-default flag: it reports it and changes nothing', async () => {
    await backfillMissingFlags(client as PrismaClient);
    const updated = client.$runCommandRaw.mock.calls.map((c: any[]) => c[0]).filter((c: any) => c.update === 'TrainingMaterial');
    expect(updated).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('TrainingMaterial.isCurrentVersion is missing on 1 record'));
  });

  it('is a no-op on a second run', async () => {
    await backfillMissingFlags(client as PrismaClient);
    client.$runCommandRaw.mockClear(); client.auditTrail.create.mockClear();
    await backfillMissingFlags(client as PrismaClient);
    expect(client.$runCommandRaw.mock.calls.filter((c: any[]) => c[0].update)).toEqual([]);
    expect(client.auditTrail.create).not.toHaveBeenCalled();
  });
});
