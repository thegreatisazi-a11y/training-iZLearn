import { describe, expect, it } from 'vitest';
import { trainingBucket } from './teamTrainingFilter';
import { sortTableRows } from '@/lib/tableSort';

describe('team member training filters and sorting', () => {
  it('keeps completed, blocked, overdue, pending and not-required rows in distinct buckets', () => {
    const rows = [
      { status: 'COMPLETED', isPassed: true, isBlocked: false },
      { status: 'OVERDUE', isPassed: false, isBlocked: false },
      { status: 'PENDING', isPassed: false, isBlocked: true },
      { status: 'DEFERRED', isPassed: false, isBlocked: false },
      { status: 'NOT_REQUIRED', isPassed: false, isBlocked: false },
    ];
    expect(rows.map(trainingBucket)).toEqual(['completed', 'overdue', 'blocked', 'pending', 'notRequired']);
  });

  it('sorts numeric scores as numbers and keeps missing values at the end', () => {
    const rows = [{ score: 100 }, { score: null }, { score: 20 }];
    expect(sortTableRows(rows, { key: 'score', direction: 'asc' }, (row) => row.score))
      .toEqual([{ score: 20 }, { score: 100 }, { score: null }]);
    expect(sortTableRows(rows, { key: 'score', direction: 'desc' }, (row) => row.score))
      .toEqual([{ score: 100 }, { score: 20 }, { score: null }]);
  });
});
