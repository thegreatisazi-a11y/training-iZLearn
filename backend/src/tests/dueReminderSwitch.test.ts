jest.mock('../config/prisma', () => ({ prisma: { trainingAssignment: { findMany: jest.fn(), update: jest.fn() } } }));
jest.mock('../services/systemConfig.service', () => ({ getBool: jest.fn(), getList: jest.fn() }));
jest.mock('../services/notification.service', () => ({
  notifyTrainingDue: jest.fn(), notifyTrainingOverdue: jest.fn(), notifyTrainingAssigned: jest.fn(),
}));
jest.mock('../services/assessment.service', () => ({ finalizeStaleAttempts: jest.fn().mockResolvedValue(0) }));
jest.mock('../config/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { prisma } from '../config/prisma';
import { getBool, getList } from '../services/systemConfig.service';
import { notifyTrainingDue, notifyTrainingOverdue } from '../services/notification.service';
import { runDueReminderCheck } from '../jobs/processors/dueReminder.processor';

const findMany = prisma.trainingAssignment.findMany as jest.Mock;
const dueSoon = { id: 'a1', userId: 'u1', topicId: 't1', dueDate: new Date(Date.now() + 3 * 86_400_000) };
const late = { id: 'a2', userId: 'u2', topicId: 't2', dueDate: new Date(Date.now() - 3 * 86_400_000), overdueNotifiedAt: null };

beforeEach(() => {
  jest.clearAllMocks();
  (getList as jest.Mock).mockResolvedValue(['3']);
  // deferred → none; overdue candidates → late; each threshold → dueSoon
  findMany.mockImplementation(({ where }) => Promise.resolve(
    where.status === 'DEFERRED' ? [] : where.dueDate?.lt ? [late] : [dueSoon],
  ));
});

describe('"Due-date reminders" switch', () => {
  it('on: sends the reminder before the due date', async () => {
    (getBool as jest.Mock).mockResolvedValue(true);
    await runDueReminderCheck();
    expect(notifyTrainingDue).toHaveBeenCalledWith('u1', 't1', dueSoon.dueDate);
  });
  it('off: sends no reminders, but overdue training is still marked and notified', async () => {
    (getBool as jest.Mock).mockResolvedValue(false);
    await runDueReminderCheck();
    expect(notifyTrainingDue).not.toHaveBeenCalled();
    expect(prisma.trainingAssignment.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a2' } }));
    expect(notifyTrainingOverdue).toHaveBeenCalledWith('u2', 't2', late.dueDate);
  });
});
