import { notifyJdDecision } from '../services/notification.service';
import { queueEmail } from '../services/email.service';
import { getSetting } from '../services/notificationSetting.service';

jest.mock('../config/prisma', () => ({ prisma: { user: { findFirst: jest.fn(async () => ({ id: 'employee', fullName: 'Employee', email: 'employee@example.test' })) } } }));
jest.mock('../config/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../services/email.service', () => ({ queueEmail: jest.fn() }));
jest.mock('../services/systemConfig.service', () => ({ getConfig: jest.fn(async () => 'Test company') }));
jest.mock('../services/notificationSetting.service', () => ({ getSetting: jest.fn() }));
beforeEach(() => { jest.clearAllMocks(); jest.mocked(queueEmail).mockRejectedValue(new Error('Queue unavailable')); jest.mocked(getSetting).mockResolvedValue(null); });

it('keeps ordinary JD notifications best-effort', async () => {
  await expect(notifyJdDecision('employee', 'JD', 'assigned')).resolves.toBeUndefined();
});
it('lets bulk issuance report queue failures without retrying or recreating a JD', async () => {
  await expect(notifyJdDecision('employee', 'JD', 'issued', true)).rejects.toThrow('Queue unavailable');
  expect(queueEmail).toHaveBeenCalledTimes(1);
});
it('does not count intentionally disabled notifications as failures', async () => {
  jest.mocked(getSetting).mockResolvedValue({ enabled: false } as never);
  await expect(notifyJdDecision('employee', 'JD', 'issued', true)).resolves.toBeUndefined();
  expect(queueEmail).not.toHaveBeenCalled();
});
