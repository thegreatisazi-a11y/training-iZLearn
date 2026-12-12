import type { PrismaClient, Prisma } from '@prisma/client';

/**
 * Back-fill boolean flags that older Question / TrainingMaterial documents never received.
 *
 * Prisma applies `@default(false)` only when it CREATES a document. Rows written before a
 * flag existed simply lack it, and in MongoDB `{ isStaged: false }` does not match a missing
 * field. So every query that filters `isStaged: false` (start an assessment, publish, clone,
 * the learner's material list) silently skipped those rows — on live data 62 of 131
 * questions, which left TRN-2026-0025 with "This course has no assessment questions yet".
 *
 * Only flags whose default is `false` and whose meaning for an old row is unambiguous are
 * filled (an old row was never staged, never pending removal, never deleted …). Flags that
 * default to `true` (`isActive`, `isCurrentVersion`) are NOT guessed: a missing one is
 * counted and reported so it can be reviewed, because setting it could resurface
 * superseded material.
 *
 * Idempotent (matches only missing fields), so it runs on every release. Each field that
 * changed gets one SYSTEM audit row listing the affected record ids.
 */
export const BACKFILL_FALSE_FLAGS: Record<string, string[]> = {
  Question: ['isStaged', 'pendingRemoval', 'isMandatory', 'isDeleted'],
  TrainingMaterial: ['isStaged', 'isObsolete', 'isInstruction', 'isDeleted'],
};
export const REPORT_ONLY_TRUE_FLAGS: Record<string, string[]> = {
  Question: ['isActive'],
  TrainingMaterial: ['isCurrentVersion'],
};

interface FindResult { cursor?: { firstBatch?: { _id: string }[] } }

async function idsMissing(prisma: PrismaClient, collection: string, field: string): Promise<string[]> {
  const res = (await prisma.$runCommandRaw({
    find: collection,
    filter: { [field]: { $exists: false } },
    projection: { _id: 1 },
    batchSize: 100000,
  })) as FindResult;
  return (res.cursor?.firstBatch ?? []).map((d) => String(d._id));
}

export async function backfillMissingFlags(prisma: PrismaClient): Promise<void> {
  for (const [collection, fields] of Object.entries(BACKFILL_FALSE_FLAGS)) {
    for (const field of fields) {
      const ids = await idsMissing(prisma, collection, field);
      if (!ids.length) continue;
      await prisma.$runCommandRaw({
        update: collection,
        updates: [{ q: { [field]: { $exists: false } }, u: { $set: { [field]: false } }, multi: true }],
      });
      await prisma.auditTrail.create({ data: {
        userId: 'SYSTEM', userFullName: 'System', action: 'UPDATE', entityType: collection, entityId: null,
        oldValue: { field, value: null, recordIds: ids } as Prisma.InputJsonValue,
        newValue: { field, value: false, count: ids.length } as Prisma.InputJsonValue,
        reasonForChange: `Release back-fill: ${field} was missing on records created before the field existed; set to its schema default (false) so they match queries again`,
      } });
      console.log(`   ✓ ${collection}.${field}: set the missing value to false on ${ids.length} record(s)`);
    }
  }
  for (const [collection, fields] of Object.entries(REPORT_ONLY_TRUE_FLAGS)) {
    for (const field of fields) {
      const ids = await idsMissing(prisma, collection, field);
      if (ids.length) {
        console.warn(`   ! ${collection}.${field} is missing on ${ids.length} record(s); not changed — review: ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ' …' : ''}`);
      }
    }
  }
}
