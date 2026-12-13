const queue = (name: string) => ({
  name,
  repeatables: [] as Array<{ key: string; cron: string; tz?: string }>,
  getRepeatableJobs: jest.fn(async function (this: any) { return this.repeatables; }),
  removeRepeatableByKey: jest.fn(async function (this: any, key: string) { this.repeatables = this.repeatables.filter((r: any) => r.key !== key); }),
  add: jest.fn(async function (this: any, _data: unknown, opts: any) { this.repeatables.push({ key: `${name}:${opts.repeat.cron}`, ...opts.repeat }); }),
  process: jest.fn(), on: jest.fn(), pause: jest.fn(),
});
const queues = {
  emailQueue: queue('email'), adSyncQueue: queue('ad-sync'), refresherQueue: queue('refresher'),
  dueReminderQueue: queue('due'), backupQueue: queue('backup'),
};
jest.mock('../jobs/queue', () => ({ ...queues, allQueues: Object.values(queues) }));
const settings: Record<string, string> = {};
jest.mock('../services/systemConfig.service', () => {
  const { EventEmitter } = jest.requireActual('events');
  return {
    configEvents: new EventEmitter(),
    getConfig: jest.fn(async (k: string) => settings[k] ?? ''),
    getBool: jest.fn(async (k: string) => settings[k] === 'true'),
    getTimezone: jest.fn(async () => settings['system.timezone'] ?? 'Asia/Kolkata'),
  };
});
jest.mock('../services/email.service', () => ({ sendQueuedEmail: jest.fn() }));
jest.mock('../jobs/processors/refresher.processor', () => ({ runRefresherCheck: jest.fn() }));
jest.mock('../jobs/processors/dueReminder.processor', () => ({ runDueReminderCheck: jest.fn() }));
jest.mock('../jobs/processors/adSync.processor', () => ({ runAdSync: jest.fn() }));
jest.mock('../jobs/processors/backup.processor', () => ({ runBackupJob: jest.fn() }));
jest.mock('../services/restoreMaintenance.service', () => ({ restoreMaintenanceActive: jest.fn(() => false) }));
jest.mock('../services/restoreJobs.service', () => ({ resumeRestoreJobs: jest.fn() }));
jest.mock('../config/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { scheduleRepeatableJobs, startJobs } from '../jobs';
import { configEvents } from '../services/systemConfig.service';
import { runBackupJob } from '../jobs/processors/backup.processor';
import { runAdSync } from '../jobs/processors/adSync.processor';

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  Object.assign(settings, { 'ldap.enabled': 'true', 'ldap.sync_cron': '0 2 * * *', 'backup.auto_enabled': 'true', 'backup.cron_expression': '0 1 * * *', 'system.timezone': 'Asia/Kolkata' });
  Object.values(queues).forEach((q) => { q.repeatables = []; });
});

describe('scheduled jobs follow System Configuration', () => {
  it('runs each job once, in the configured time zone', async () => {
    await scheduleRepeatableJobs();
    expect(queues.backupQueue.repeatables).toEqual([{ key: 'backup:0 1 * * *', cron: '0 1 * * *', tz: 'Asia/Kolkata' }]);
    expect(queues.adSyncQueue.repeatables).toHaveLength(1);
  });

  it('a changed schedule replaces the old one instead of running beside it', async () => {
    await scheduleRepeatableJobs();
    settings['backup.cron_expression'] = '30 23 * * *';
    await scheduleRepeatableJobs();
    expect(queues.backupQueue.repeatables.map((r) => r.cron)).toEqual(['30 23 * * *']);
  });

  it('switching automatic backups (or Active Directory) off removes the schedule', async () => {
    await scheduleRepeatableJobs();
    settings['backup.auto_enabled'] = 'false';
    settings['ldap.enabled'] = 'false';
    await scheduleRepeatableJobs();
    expect(queues.backupQueue.repeatables).toEqual([]);
    expect(queues.adSyncQueue.repeatables).toEqual([]);
  });

  it('an invalid stored cron falls back to the default instead of failing', async () => {
    settings['backup.cron_expression'] = 'nightly';
    await scheduleRepeatableJobs();
    expect(queues.backupQueue.repeatables.map((r) => r.cron)).toEqual(['0 1 * * *']);
  });

  it('two quick saves cannot leave an old backup schedule behind', async () => {
    // Make Redis slow to add, so the two updates would interleave if they ran side by side:
    // the second would find nothing to remove while the first's add was still in flight.
    const original = queues.backupQueue.add.getMockImplementation()!;
    queues.backupQueue.add.mockImplementation(async function (this: any, ...args: [unknown, any]) {
      await new Promise((r) => setTimeout(r, 10));
      return original.apply(this, args);
    });
    const first = scheduleRepeatableJobs(); // still on
    await new Promise((r) => setTimeout(r, 1)); // the first save has read "on" and is mid-update
    settings['backup.auto_enabled'] = 'false';
    const second = scheduleRepeatableJobs(); // switched off
    await Promise.all([first, second]);
    expect(queues.backupQueue.repeatables).toEqual([]);
    queues.backupQueue.add.mockImplementation(original);
  });

  it('a scheduled run that no longer matches the settings does nothing; a run on demand always runs', async () => {
    await startJobs();
    const lastHandler = (q: { process: jest.Mock }) => q.process.mock.calls[q.process.mock.calls.length - 1][0];
    const backup = lastHandler(queues.backupQueue) as (job: any) => Promise<unknown>;
    const adSync = lastHandler(queues.adSyncQueue) as (job: any) => Promise<unknown>;
    const scheduled = (cron: string, tz = 'Asia/Kolkata') => ({ data: { triggeredBy: 'SYSTEM' }, opts: { repeat: { cron, tz } }, queue: { name: 'backup' } });
    jest.mocked(runBackupJob).mockClear();
    jest.mocked(runAdSync).mockClear();

    await backup(scheduled('0 1 * * *'));
    expect(runBackupJob).toHaveBeenCalledTimes(1); // current schedule: runs
    await backup(scheduled('30 23 * * *'));
    await backup(scheduled('0 1 * * *', 'Europe/London'));
    expect(runBackupJob).toHaveBeenCalledTimes(1); // an old schedule or time zone: skipped
    settings['backup.auto_enabled'] = 'false';
    await backup(scheduled('0 1 * * *'));
    expect(runBackupJob).toHaveBeenCalledTimes(1); // switched off: skipped
    await backup({ data: { triggeredBy: 'admin' }, opts: {} });
    expect(runBackupJob).toHaveBeenCalledTimes(2); // "Back up now": always runs

    settings['ldap.enabled'] = 'false';
    await adSync(scheduled('0 2 * * *'));
    expect(runAdSync).not.toHaveBeenCalled();
  });

  it('applies a saved change at once, without a restart', async () => {
    await startJobs();
    settings['system.timezone'] = 'Europe/London';
    configEvents.emit('changed', ['system.timezone']);
    await flush(); await flush();
    expect(queues.backupQueue.repeatables).toEqual([{ key: 'backup:0 1 * * *', cron: '0 1 * * *', tz: 'Europe/London' }]);
    queues.backupQueue.add.mockClear();
    configEvents.emit('changed', ['org.name']); // unrelated setting: nothing rescheduled
    await flush();
    expect(queues.backupQueue.add).not.toHaveBeenCalled();
  });
});
