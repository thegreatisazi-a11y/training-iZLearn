export type TrainingBucket = 'all' | 'completed' | 'pending' | 'overdue' | 'blocked' | 'notRequired';

export function trainingBucket(row: { status: string; isPassed: boolean; isBlocked: boolean }): Exclude<TrainingBucket, 'all'> {
  if (row.status === 'NOT_REQUIRED') return 'notRequired';
  if (row.isPassed || row.status === 'COMPLETED' || row.status === 'WAIVED') return 'completed';
  if (row.isBlocked || row.status === 'BLOCKED') return 'blocked';
  if (row.status === 'OVERDUE') return 'overdue';
  return 'pending';
}
