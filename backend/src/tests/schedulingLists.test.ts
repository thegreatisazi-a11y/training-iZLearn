import { prisma } from '../config/prisma';
import { listOfflineRecords, listOjtRecords, listSchedules } from '../services/schedule.service';

jest.mock('../config/prisma', () => ({ prisma: {
  trainingAssignment: { findMany: jest.fn() },
  trainingSchedule: { findMany: jest.fn(), count: jest.fn() },
  ojtRecord: { findMany: jest.fn(), count: jest.fn() },
  offlineTrainingRecord: { findMany: jest.fn(), count: jest.fn() },
} }));
jest.mock('../services/storage.service', () => ({}));
jest.mock('../services/notification.service', () => ({ notifyScheduleCreated: jest.fn() }));
jest.mock('../middlewares/auditTrail.middleware', () => ({ auditedTransaction: jest.fn() }));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../services/systemConfig.service', () => ({ getNumber: jest.fn() }));

const query = { page: 1, pageSize: 50, sortDir: 'desc' as const, includeInactive: false };
const own = { all: false as const, userIds: ['user1'] };

describe('scheduling list queries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(prisma.trainingAssignment.findMany).mockResolvedValue([]);
    jest.mocked(prisma.trainingSchedule.findMany).mockResolvedValue([]);
    jest.mocked(prisma.trainingSchedule.count).mockResolvedValue(0);
    jest.mocked(prisma.ojtRecord.findMany).mockResolvedValue([]);
    jest.mocked(prisma.ojtRecord.count).mockResolvedValue(0);
    jest.mocked(prisma.offlineTrainingRecord.findMany).mockResolvedValue([]);
    jest.mocked(prisma.offlineTrainingRecord.count).mockResolvedValue(0);
  });

  it('restricts schedules to assignments for user1 or schedules created by user1', async () => {
    await listSchedules(query, { scope: own });
    expect(prisma.trainingAssignment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: { in: ['user1'] } }),
    }));
    expect(prisma.trainingSchedule.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: [{ id: { in: [] } }, { createdBy: 'user1' }] }),
    }));
  });

  it('restricts OJT records to user1', async () => {
    await listOjtRecords(query, { scope: own });
    expect(prisma.ojtRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: { in: ['user1'] } }),
    }));
  });

  it('restricts offline records to those including or created by user1', async () => {
    await listOfflineRecords(query, { scope: own });
    expect(prisma.offlineTrainingRecord.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      select: { id: true, traineeIds: true, createdBy: true },
    }));
    expect(prisma.offlineTrainingRecord.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ id: { in: [] } }),
    }));
  });
});
