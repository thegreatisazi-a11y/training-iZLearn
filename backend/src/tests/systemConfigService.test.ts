import { prisma } from '../config/prisma';
import { configEvents, getOrgInfo, invalidateConfigCache, ipAllowed, listConfig, updateConfig } from '../services/systemConfig.service';
import { getDisplayTimezone, formatDateTime } from '../utils/dateUtils';
import { exportStamp } from '@izlearn/shared';

let rows: Array<{ key: string; value: string; updatedAt?: Date; updatedBy?: string }> = [];
jest.mock('../config/prisma', () => {
  const p: any = {
    systemConfig: {
      findMany: jest.fn(async ({ where }: any = {}) => rows.filter((r) => !where?.key?.in || where.key.in.includes(r.key))),
      upsert: jest.fn(async ({ where, update }: any) => {
        const row = rows.find((r) => r.key === where.key);
        if (row) row.value = update.value; else rows.push({ key: where.key, value: update.value });
        return { key: where.key, value: update.value };
      }),
    },
    auditTrail: { create: jest.fn() },
  };
  p.$transaction = jest.fn(async (work: (tx: unknown) => unknown) => work(p));
  return { prisma: p };
});
jest.mock('../services/branding.service', () => ({ resolveLogo: jest.fn(async () => ''), forgetLogo: jest.fn() }));

const db = prisma as any;
const audits = () => db.auditTrail.create.mock.calls.map((c: any[]) => c[0].data);

beforeEach(() => {
  jest.clearAllMocks();
  rows = [{ key: 'smtp.password', value: 'Sup3r-secret' }, { key: 'auth.lockout_minutes', value: '30' }];
  invalidateConfigCache();
});

describe('System Configuration service', () => {
  it('lists every setting, including ones never saved, and never returns a secret', async () => {
    const list = await listConfig();
    expect(list.find((i) => i.key === 'smtp.password')).toMatchObject({ value: '', hasValue: true });
    expect(list.find((i) => i.key === 'material.lock_after_completion')).toMatchObject({ value: 'false' });
    expect(list.some((i) => i.key === 'backup.destination_path')).toBe(false);
    expect(JSON.stringify(list)).not.toContain('Sup3r-secret');
  });

  it('refuses an invalid value and writes nothing', async () => {
    await expect(updateConfig([{ key: 'auth.lockout_minutes', value: '0' }], 'admin')).rejects.toMatchObject({ statusCode: 400 });
    expect(db.systemConfig.upsert).not.toHaveBeenCalled();
  });

  it('audits each real change as CONFIG_CHANGE, with secrets redacted, and skips unchanged values', async () => {
    const changed = jest.fn();
    configEvents.on('changed', changed);
    await updateConfig([
      { key: 'auth.lockout_minutes', value: '30' }, // unchanged
      { key: 'auth.max_failed_attempts', value: '3' },
      { key: 'smtp.password', value: 'N3w-secret' },
    ], 'admin');
    configEvents.removeListener('changed', changed);
    const rowsWritten = audits();
    expect(rowsWritten.map((a: any) => a.newValue.key)).toEqual(['auth.max_failed_attempts', 'smtp.password']);
    expect(rowsWritten.every((a: any) => a.action === 'CONFIG_CHANGE')).toBe(true);
    expect(rowsWritten[0]).toMatchObject({ oldValue: { value: '5' }, newValue: { value: '3' } });
    expect(JSON.stringify(rowsWritten)).not.toMatch(/Sup3r-secret|N3w-secret/);
    expect(changed).toHaveBeenCalledWith(['auth.max_failed_attempts', 'smtp.password']);
  });

  it('refuses an allow-list that would lock out the person saving it', async () => {
    await expect(updateConfig([{ key: 'security.allowed_ip_ranges', value: '10.9.0.0/16' }], 'admin', { requesterIp: '::ffff:10.1.2.3' }))
      .rejects.toThrow('would lock you out');
    await expect(updateConfig([{ key: 'security.allowed_ip_ranges', value: '10.1.0.0/16' }], 'admin', { requesterIp: '10.1.2.3' })).resolves.toBeTruthy();
  });

  it('applies the time zone to every formatter and export filename', async () => {
    await updateConfig([{ key: 'system.timezone', value: 'Europe/London' }], 'admin');
    expect(getDisplayTimezone()).toBe('Europe/London');
    expect(formatDateTime(new Date('2026-12-12T12:00:00Z'))).toBe('12/12/26 12:00');
    expect(exportStamp(new Date('2026-12-12T12:00:00Z'))).toBe('20261212-1200');
    expect((await getOrgInfo()).timezone).toBe('Europe/London');
    await updateConfig([{ key: 'system.timezone', value: 'Asia/Kolkata' }], 'admin');
    expect(formatDateTime(new Date('2026-12-12T12:00:00Z'))).toBe('12/12/26 17:30');
  });
});

describe('IP allow-list matching', () => {
  it('treats a plain address as exact (192.168.1.1 no longer admits .10–.199)', () => {
    expect(ipAllowed('192.168.1.1', ['192.168.1.1'])).toBe(true);
    expect(ipAllowed('192.168.1.10', ['192.168.1.1'])).toBe(false);
    expect(ipAllowed('192.168.1.150', ['192.168.1.1'])).toBe(false);
  });
  it('matches CIDR networks and dot-ended prefixes', () => {
    expect(ipAllowed('10.1.250.3', ['10.1.0.0/16'])).toBe(true);
    expect(ipAllowed('10.2.0.1', ['10.1.0.0/16'])).toBe(false);
    expect(ipAllowed('::ffff:192.168.5.9', ['192.168.5.'])).toBe(true);
    expect(ipAllowed('192.168.50.9', ['192.168.5.'])).toBe(false);
    expect(ipAllowed('8.8.8.8', ['0.0.0.0/0'])).toBe(true);
  });
});
