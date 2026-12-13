import type { PrismaClient } from '@prisma/client';
import { backfillMissingFlags, BACKFILL_BATCH_SIZE } from '../../prisma/backfillMissingFlags';

// F3 (test report 12-Dec-2026): 62 of 131 live questions had no `isStaged`, and MongoDB's
// `{ isStaged: false }` does not match a missing field, so TRN-2026-0025 could not start.

describe('backfillMissingFlags', () => {
  // A fake database with transactions: writes inside a failed transaction are discarded.
  let missing: Record<string, string[]>; let audits: any[]; let client: any; let failAudit: boolean;
  const delegate = (collection: string, pending: Array<() => void>) => ({
    updateMany: jest.fn(async ({ where, data }: any) => {
      const field = Object.keys(data)[0];
      pending.push(() => { missing[`${collection}.${field}`] = (missing[`${collection}.${field}`] ?? []).filter((id) => !where.id.in.includes(id)); });
      return { count: where.id.in.length };
    }),
  });
  beforeEach(() => {
    missing = { 'Question.isStaged': ['q1', 'q2'], 'TrainingMaterial.isCurrentVersion': ['m9'] };
    audits = []; failAudit = false;
    client = {
      $runCommandRaw: jest.fn(async (cmd: any) => {
        const field = Object.keys(cmd.filter)[0];
        return { cursor: { firstBatch: (missing[`${cmd.find}.${field}`] ?? []).map((_id) => ({ _id })) } };
      }),
      $transaction: jest.fn(async (work: (tx: any) => Promise<void>) => {
        const pending: Array<() => void> = []; const pendingAudits: any[] = [];
        const tx = {
          question: delegate('Question', pending), trainingMaterial: delegate('TrainingMaterial', pending),
          auditTrail: { create: jest.fn(async (a: any) => { if (failAudit) throw new Error('audit write failed'); pendingAudits.push(a.data); }) },
        };
        await work(tx); // throws → nothing below runs, so nothing is committed
        pending.forEach((apply) => apply()); audits.push(...pendingAudits);
      }),
    };
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('sets a missing false-default flag to false and audits the record ids in the same transaction', async () => {
    await backfillMissingFlags(client as PrismaClient);
    expect(missing['Question.isStaged']).toEqual([]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      userId: 'SYSTEM', entityType: 'Question', oldValue: { field: 'isStaged', recordIds: ['q1', 'q2'] }, newValue: { value: false, count: 2 },
    });
  });

  it('if the audit row cannot be written, the records stay unchanged so a rerun repairs them', async () => {
    failAudit = true;
    await expect(backfillMissingFlags(client as PrismaClient)).rejects.toThrow('audit write failed');
    expect(missing['Question.isStaged']).toEqual(['q1', 'q2']);
    failAudit = false;
    await backfillMissingFlags(client as PrismaClient);
    expect(missing['Question.isStaged']).toEqual([]);
    expect(audits).toHaveLength(1);
  });

  it('splits a large back-fill into batches, each with its own audit row', async () => {
    missing['Question.isStaged'] = Array.from({ length: BACKFILL_BATCH_SIZE + 3 }, (_, i) => `q${i}`);
    await backfillMissingFlags(client as PrismaClient);
    expect(audits.map((a) => a.oldValue.recordIds.length)).toEqual([BACKFILL_BATCH_SIZE, 3]);
  });

  it('never guesses a true-default flag: it reports it and changes nothing', async () => {
    await backfillMissingFlags(client as PrismaClient);
    expect(missing['TrainingMaterial.isCurrentVersion']).toEqual(['m9']);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('TrainingMaterial.isCurrentVersion is missing on 1 record'));
  });

  it('is a no-op on a second run', async () => {
    await backfillMissingFlags(client as PrismaClient);
    client.$transaction.mockClear();
    await backfillMissingFlags(client as PrismaClient);
    expect(client.$transaction).not.toHaveBeenCalled();
    expect(audits).toHaveLength(1);
  });
});
