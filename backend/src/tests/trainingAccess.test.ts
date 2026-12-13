import { prisma } from '../config/prisma';
import { assertAssignedIfRequired, materialLockedForUser, ownAssignmentId } from '../utils/trainingAccess';
import { getBool } from '../services/systemConfig.service';

jest.mock('../config/prisma', () => ({ prisma: { trainingAssignment: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() } } }));
jest.mock('../services/systemConfig.service', () => ({ getBool: jest.fn(async () => true) }));
const db = prisma as any;
beforeEach(() => { jest.clearAllMocks(); jest.mocked(getBool).mockResolvedValue(true); });

describe('assignment ownership', () => {
  it('accepts only the learner’s own assignment for this course', async () => {
    db.trainingAssignment.findFirst.mockResolvedValueOnce({ id: 'mine' });
    await expect(ownAssignmentId('u1', 't1', 'mine')).resolves.toBe('mine');
    expect(db.trainingAssignment.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'mine', userId: 'u1', topicId: 't1', isDeleted: false });
    db.trainingAssignment.findFirst.mockResolvedValueOnce(null); // someone else's id
    await expect(ownAssignmentId('u1', 't1', 'theirs')).rejects.toMatchObject({ statusCode: 404 });
    await expect(ownAssignmentId('u1', 't1')).resolves.toBeUndefined();
  });
});

describe('assessment.require_assignment', () => {
  it('needs an open assignment; an old COMPLETED or WAIVED one does not count', async () => {
    db.trainingAssignment.count.mockResolvedValueOnce(0);
    await expect(assertAssignedIfRequired('u1', 't1')).rejects.toMatchObject({ statusCode: 403 });
    expect(db.trainingAssignment.count.mock.calls[0][0].where.status.in).toEqual(['PENDING', 'IN_PROGRESS', 'OVERDUE', 'BLOCKED']);
    db.trainingAssignment.count.mockResolvedValueOnce(1);
    await expect(assertAssignedIfRequired('u1', 't1')).resolves.toBeUndefined();
  });
  it('does nothing while the setting is off', async () => {
    jest.mocked(getBool).mockResolvedValueOnce(false);
    await expect(assertAssignedIfRequired('u1', 't1')).resolves.toBeUndefined();
    expect(db.trainingAssignment.count).not.toHaveBeenCalled();
  });
});

describe('material.lock_after_completion', () => {
  it('locks after completion, and re-opens when the course is assigned again (refresher, new version)', async () => {
    db.trainingAssignment.findMany.mockResolvedValueOnce([{ status: 'COMPLETED' }]);
    await expect(materialLockedForUser('u1', 't1')).resolves.toBe(true);
    db.trainingAssignment.findMany.mockResolvedValueOnce([{ status: 'COMPLETED' }, { status: 'PENDING' }]);
    await expect(materialLockedForUser('u1', 't1')).resolves.toBe(false);
    db.trainingAssignment.findMany.mockResolvedValueOnce([{ status: 'IN_PROGRESS' }]);
    await expect(materialLockedForUser('u1', 't1')).resolves.toBe(false);
  });
});
