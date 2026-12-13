import nodemailer from 'nodemailer';
import { assertTemplateVariables } from '../services/notificationSetting.service';
import { storeLogo, resolveLogo, forgetLogo } from '../services/branding.service';
import * as storage from '../services/storage.service';
import { sendQueuedEmail } from '../services/email.service';

jest.mock('../config/prisma', () => ({ prisma: { emailNotificationLog: { update: jest.fn() }, notificationSetting: {} } }));
jest.mock('../services/storage.service', () => ({ putBuffer: jest.fn(), getBuffer: jest.fn() }));
jest.mock('../config/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../config/redis', () => ({ redisReady: () => true }));
jest.mock('../jobs/queue', () => ({ emailQueue: { add: jest.fn() } }));
const settings: Record<string, string> = {};
jest.mock('../services/systemConfig.service', () => ({
  getConfig: jest.fn(async (k: string) => settings[k] ?? ''),
  getNumber: jest.fn(async (k: string, d: number) => (settings[k] ? Number(settings[k]) : d)),
  getBool: jest.fn(async (k: string, d: boolean) => (settings[k] ? settings[k] === 'true' : d)),
}));
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: jest.fn(() => ({ sendMail: jest.fn() })) } }));

describe('email templates', () => {
  it('refuses a placeholder the email does not have (it used to send a blank)', () => {
    expect(() => assertTemplateVariables('accountCreated', { subject: 'Welcome {{userName}} to {{orgName}}' })).not.toThrow();
    expect(() => assertTemplateVariables('accountCreated', { bodyHtml: '<p>Hello {{recipient}}</p>' })).toThrow('{{recipient}} is not available');
  });
});

describe('organisation logo', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  it('stores a real PNG and renders it as a data: URI', async () => {
    const key = await storeLogo(`data:image/png;base64,${png.toString('base64')}`);
    expect(key).toMatch(/^branding\/logo-[0-9a-f-]{36}\.png$/);
    jest.mocked(storage.getBuffer).mockResolvedValue(png);
    forgetLogo();
    await expect(resolveLogo(key)).resolves.toBe(`data:image/png;base64,${png.toString('base64')}`);
    // The fixed key used before still prints.
    forgetLogo();
    await expect(resolveLogo('branding/logo.png')).resolves.toBe(`data:image/png;base64,${png.toString('base64')}`);
  });
  it('stores every replacement under a new key, so it is always an audited setting change and never overwrites the logo in use', async () => {
    jest.mocked(storage.putBuffer).mockClear();
    const first = await storeLogo(`data:image/png;base64,${png.toString('base64')}`);
    const second = await storeLogo(`data:image/png;base64,${png.toString('base64')}`);
    expect(second).not.toBe(first);
    expect(jest.mocked(storage.putBuffer).mock.calls.map((c) => c[0])).toEqual([first, second]);
  });
  it('refuses a file that only claims to be an image, or is too big', async () => {
    await expect(storeLogo(`data:image/png;base64,${Buffer.from('<svg onload=x>').toString('base64')}`)).rejects.toThrow('not a PNG or JPEG');
    await expect(storeLogo(`data:image/png;base64,${Buffer.alloc(1024 * 1024 + 1, 0x89).toString('base64')}`)).rejects.toThrow('at most 1 MB');
    await expect(storeLogo('data:image/svg+xml;base64,PHN2Zz4=')).rejects.toThrow('PNG or JPEG');
  });
  it('prints no logo for the old relative default rather than a broken image', async () => {
    await expect(resolveLogo('/assets/logo.png')).resolves.toBe('');
    await expect(resolveLogo('https://intranet/logo.png')).resolves.toBe('https://intranet/logo.png');
  });
});

const lastTransport = () => { const calls = jest.mocked(nodemailer.createTransport).mock.calls; return calls[calls.length - 1][0]; };

describe('SMTP transport', () => {
  const job = { logId: 'l', to: 'a@b.c', subject: 's', html: 'h' };
  it('says clearly that email is not configured when the host is empty', async () => {
    settings['smtp.host'] = '';
    await expect(sendQueuedEmail(job)).rejects.toThrow('Mail server is empty');
  });
  it('requires STARTTLS by default and sets time limits', async () => {
    Object.assign(settings, { 'smtp.host': 'mail.corp.local', 'smtp.port': '587' });
    await sendQueuedEmail(job);
    expect(lastTransport()).toMatchObject({
      host: 'mail.corp.local', port: 587, secure: false, requireTLS: true, connectionTimeout: 15_000, socketTimeout: 60_000,
    });
    settings['smtp.require_tls'] = 'false';
    await sendQueuedEmail(job);
    expect(lastTransport()).toMatchObject({ requireTLS: false });
  });
});
