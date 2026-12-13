import { queueEmail } from '../services/email.service';
import { prisma } from '../config/prisma';
import { emailQueue } from '../jobs/queue';

let ready = true;
jest.mock('../config/prisma', () => ({
  prisma: {
    emailNotificationLog: {
      create: jest.fn(async ({ data }: any) => ({ id: 'log-1', ...data })),
      update: jest.fn(async ({ data }: any) => ({ id: 'log-1', ...data })),
    },
  },
}));
jest.mock('../jobs/queue', () => ({ emailQueue: { add: jest.fn() } }));
jest.mock('../config/redis', () => ({ redisReady: () => ready }));
jest.mock('../config/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../services/systemConfig.service', () => ({ getConfig: jest.fn(), getNumber: jest.fn(), getBool: jest.fn() }));

const input = { toEmail: 'learner@example.test', type: 'test', subject: 'Hello', html: '<p>Hi</p>' };

beforeEach(() => {
  ready = true;
  jest.mocked(prisma.emailNotificationLog.update).mockClear();
  jest.mocked(emailQueue.add).mockReset();
});

describe('an email that cannot be queued', () => {
  it('stays QUEUED only when a worker job exists to send it', async () => {
    jest.mocked(emailQueue.add).mockResolvedValue({} as never);
    const log = await queueEmail(input);
    expect(log?.status).toBe('QUEUED');
    expect(prisma.emailNotificationLog.update).not.toHaveBeenCalled();
  });

  it('is marked FAILED, with the reason, when Redis refuses the job', async () => {
    jest.mocked(emailQueue.add).mockRejectedValue(new Error('READONLY You can\'t write against a read only replica.'));
    const log = await queueEmail(input);
    expect(prisma.emailNotificationLog.update).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { status: 'FAILED', errorMsg: expect.stringContaining('READONLY') },
    });
    expect(log?.status).toBe('FAILED');
  });

  it('is marked FAILED when Redis is unavailable', async () => {
    ready = false;
    const log = await queueEmail(input);
    expect(emailQueue.add).not.toHaveBeenCalled();
    expect(log?.status).toBe('FAILED');
    expect(jest.mocked(prisma.emailNotificationLog.update).mock.calls[0][0].data.errorMsg).toContain('unavailable');
  });
});
