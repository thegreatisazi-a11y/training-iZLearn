import { prisma } from '../config/prisma';
import { checkSessionActivity, setSessionLocked } from '../services/session.service';
import { passwordChangeReason } from '../services/passwordExpiry.service';
import { getBool, getPasswordPolicy } from '../services/systemConfig.service';

jest.mock('../config/prisma', () => ({ prisma: { userSession: { findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() } } }));
jest.mock('../config/redis', () => ({ setSession: jest.fn(), deleteSession: jest.fn(), deleteAllUserSessions: jest.fn() }));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn(async () => undefined) }));
jest.mock('../services/systemConfig.service', () => ({
  getAuthPolicy: jest.fn(async () => ({ sessionTimeoutMinutes: 15, maxFailedAttempts: 5, lockoutMinutes: 30 })),
  getPasswordPolicy: jest.fn(async () => ({ minLength: 8, expiryDays: 90, historyCount: 5 })),
  getBool: jest.fn(async () => false),
}));

const db = prisma as any;
const now = new Date('2026-12-12T10:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
beforeEach(() => jest.clearAllMocks());

describe('server-side inactivity lock (session.timeout_minutes)', () => {
  it('locks a session idle longer than the timeout, durably', async () => {
    db.userSession.findFirst.mockResolvedValue({ id: 's', lockedAt: null, lastActivityAt: minutesAgo(17), createdAt: minutesAgo(60) });
    await expect(checkSessionActivity('u', 'sid', now)).resolves.toBe('locked');
    expect(db.userSession.update).toHaveBeenCalledWith({ where: { id: 's' }, data: { lockedAt: now } });
  });

  it('keeps an active session open and records activity at most once a minute', async () => {
    db.userSession.findFirst.mockResolvedValue({ id: 's', lockedAt: null, lastActivityAt: minutesAgo(5), createdAt: minutesAgo(60) });
    await expect(checkSessionActivity('u', 'sid', now)).resolves.toBe('active');
    expect(db.userSession.update).toHaveBeenCalledWith({ where: { id: 's' }, data: { lastActivityAt: now } });
    db.userSession.update.mockClear();
    db.userSession.findFirst.mockResolvedValue({ id: 's', lockedAt: null, lastActivityAt: new Date(now.getTime() - 10_000), createdAt: minutesAgo(60) });
    await checkSessionActivity('u', 'sid', now);
    expect(db.userSession.update).not.toHaveBeenCalled();
  });

  it('a locked session stays locked — it no longer expires after an hour or when Redis is down', async () => {
    db.userSession.findFirst.mockResolvedValue({ id: 's', lockedAt: minutesAgo(600), lastActivityAt: minutesAgo(601), createdAt: minutesAgo(700) });
    await expect(checkSessionActivity('u', 'sid', now)).resolves.toBe('locked');
    await setSessionLocked('u', 'sid', false);
    expect(db.userSession.updateMany.mock.calls[0][0].data).toMatchObject({ lockedAt: null });
  });
});

describe('password expiry (password.expiry_days)', () => {
  const user = (daysAgo: number, extra = {}) => ({ mustChangePassword: false, passwordChangedAt: new Date(now.getTime() - daysAgo * 86_400_000), createdAt: minutesAgo(1e6), ...extra });

  it('requires a new password once the expiry has passed', async () => {
    await expect(passwordChangeReason(user(91), now)).resolves.toBe('expired');
    await expect(passwordChangeReason(user(89), now)).resolves.toBeNull();
  });
  it('counts from account creation when the password was never changed', async () => {
    await expect(passwordChangeReason({ mustChangePassword: false, passwordChangedAt: null, createdAt: new Date(now.getTime() - 100 * 86_400_000) }, now)).resolves.toBe('expired');
  });
  it('an administrator reset always requires a change', async () => {
    await expect(passwordChangeReason(user(1, { mustChangePassword: true }), now)).resolves.toBe('reset');
  });
  it('0 days never expires, and Active Directory passwords are not expired here', async () => {
    jest.mocked(getPasswordPolicy).mockResolvedValueOnce({ minLength: 8, expiryDays: 0, historyCount: 5 });
    await expect(passwordChangeReason(user(5000), now)).resolves.toBeNull();
    jest.mocked(getBool).mockResolvedValueOnce(true);
    await expect(passwordChangeReason(user(5000), now)).resolves.toBeNull();
  });
});
