import { emailQueue, adSyncQueue, refresherQueue, dueReminderQueue, backupQueue, allQueues, EmailJobData } from './queue';
import { sendQueuedEmail } from '../services/email.service';
import { runRefresherCheck } from './processors/refresher.processor';
import { runDueReminderCheck } from './processors/dueReminder.processor';
import { runAdSync } from './processors/adSync.processor';
import { runBackupJob } from './processors/backup.processor';
import { auditContext } from '../utils/auditContext';
import { getConfig, getBool, getTimezone, configEvents } from '../services/systemConfig.service';
import { isValidCron } from '@izlearn/shared';
import type { Job, Queue } from 'bull';
import { logger } from '../config/logger';
import { restoreMaintenanceActive } from '../services/restoreMaintenance.service';
import { resumeRestoreJobs } from '../services/restoreJobs.service';

/**
 * Register Bull processors and schedule the repeatable (cron) jobs. Job bodies
 * run inside a SYSTEM audit context so any writes they make are attributable.
 */
export async function startJobs(): Promise<void> {
  const maintenance = restoreMaintenanceActive();
  if (maintenance) await Promise.all(allQueues.map((queue) => queue.pause(false)));
  const runJob = <T>(work: () => Promise<T>) => {
    if (restoreMaintenanceActive()) throw new Error('Background work is paused for recovery maintenance.');
    return auditContext.runAsSystem(work);
  };
  emailQueue.process('send', 5, async (job) => runJob(() => sendQueuedEmail(job.data as EmailJobData)));
  refresherQueue.process(async () => runJob(() => runRefresherCheck()));
  dueReminderQueue.process(async () => runJob(() => runDueReminderCheck()));
  adSyncQueue.process(async (job) => {
    if (!(await scheduledRunStillWanted(job, 'ldap.enabled', 'ldap.sync_cron', '0 2 * * *'))) return;
    return runJob(() => runAdSync());
  });
  backupQueue.process(async (job) => {
    if (!(await scheduledRunStillWanted(job, 'backup.auto_enabled', 'backup.cron_expression', '0 1 * * *'))) return;
    return runJob(() => runBackupJob(job.data as { triggeredBy?: string }));
  });

  allQueues.forEach((q) =>
    q.on('failed', (job, err) => logger.error(`Job ${q.name}#${job?.id} failed`, { err: err.message })),
  );

  // A persistent marker survives a crash. Leave workers paused until operator recovery.
  if (maintenance) {
    logger.warn('Recovery maintenance is active; background jobs remain paused.');
    return;
  }

  try {
    await scheduleRepeatableJobs();
    await resumeRestoreJobs();
  } catch (error) {
    logger.error('Background scheduling unavailable', { err: (error as Error).message });
  }

  // A saved schedule, on/off switch or time zone applies at once, not at the next restart.
  configEvents.removeListener('changed', onConfigChanged);
  configEvents.on('changed', onConfigChanged);
}

const SCHEDULE_KEYS = new Set(['ldap.enabled', 'ldap.sync_cron', 'backup.auto_enabled', 'backup.cron_expression', 'system.timezone']);

function onConfigChanged(keys: string[]): void {
  if (!keys.some((k) => SCHEDULE_KEYS.has(k)) || restoreMaintenanceActive()) return;
  scheduleRepeatableJobs().catch((err) => logger.error('Rescheduling background jobs failed', { err: (err as Error).message }));
}

/**
 * A scheduled (repeatable) run checks the settings once more before it starts: if its switch
 * is now off, or its schedule is no longer the configured one, it is a leftover of an
 * earlier schedule and does nothing. A run started on demand (no repeat) always runs.
 */
async function scheduledRunStillWanted(job: Job, switchKey: string, cronKey: string, fallback: string): Promise<boolean> {
  const repeat = (job.opts as { repeat?: { cron?: string; tz?: string } }).repeat;
  if (!repeat) return true;
  const wanted = (await getBool(switchKey))
    && repeat.cron === (await cronSetting(cronKey, fallback))
    && (!repeat.tz || repeat.tz === (await getTimezone()));
  if (!wanted) logger.warn(`Skipped an outdated scheduled run of ${job.queue?.name ?? 'a job'}.`, { cron: repeat.cron, tz: repeat.tz });
  return wanted;
}

/**
 * Make `queue` run exactly one repeatable job, on `cron` in `tz` — or none when `cron` is
 * null. Bull keys a repeatable job by its cron, so adding a new schedule never replaced
 * the old one: after a change and a restart both ran (two backups a night), and switching
 * automatic backups off left the old schedule in Redis, still running. Every existing
 * repeatable job of the queue is removed first.
 */
async function setSchedule(queue: Queue, cron: string | null, tz: string, data: object = {}): Promise<void> {
  for (const job of await queue.getRepeatableJobs()) await queue.removeRepeatableByKey(job.key);
  if (cron) await queue.add(data, { repeat: { cron, tz }, removeOnComplete: true, removeOnFail: 50 });
}

/** A stored cron that is not valid (saved before validation existed) falls back to the default. */
async function cronSetting(key: string, fallback: string): Promise<string> {
  const value = (await getConfig(key)).trim();
  if (isValidCron(value)) return value;
  logger.warn(`System Configuration ${key} is not a valid cron expression; using "${fallback}".`, { value });
  return fallback;
}

/**
 * (Re)register every scheduled job from the current settings, in the configured time zone
 * (the containers run on UTC, so "01:00" used to mean 06:30 IST). Safe to call repeatedly.
 *
 * Calls run one after another. Each is a remove-then-add in Redis; two quick saves used to
 * run them interleaved, so the older one could add its schedule after the newer one had
 * switched backups off. Each run reads the settings when it starts, so the last one always
 * reflects the latest save.
 */
let scheduling: Promise<void> = Promise.resolve();
export function scheduleRepeatableJobs(): Promise<void> {
  const run = scheduling.then(registerSchedules);
  scheduling = run.catch(() => undefined);
  return run;
}

async function registerSchedules(): Promise<void> {
  try {
    const tz = await getTimezone();
    // The directory sync runs only while Active Directory sign-in is on.
    await setSchedule(adSyncQueue, (await getBool('ldap.enabled')) ? await cronSetting('ldap.sync_cron', '0 2 * * *') : null, tz);
    await setSchedule(refresherQueue, '0 3 * * *', tz);
    await setSchedule(dueReminderQueue, '0 6 * * *', tz);
    await setSchedule(
      backupQueue,
      (await getBool('backup.auto_enabled')) ? await cronSetting('backup.cron_expression', '0 1 * * *') : null,
      tz,
      { triggeredBy: 'SYSTEM' },
    );
    logger.info('Background jobs registered.', { tz });
  } catch (err) {
    logger.error('Failed to schedule repeatable jobs', { err: (err as Error).message });
    throw err;
  }
}

export async function stopJobs(): Promise<void> {
  await Promise.all(allQueues.map((q) => q.close()));
}

export { emailQueue, adSyncQueue, refresherQueue, dueReminderQueue, backupQueue };
