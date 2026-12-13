import { describe, expect, it } from 'vitest';
import { MONTH_DAY_OPTIONS, describeSchedule, ordinal, parseSchedule, scheduleToCron } from './schedule';
import { isValidCron } from '@izlearn/shared';

describe('plain-language schedules', () => {
  it('reads the common shapes', () => {
    expect(parseSchedule('0 1 * * *')).toMatchObject({ kind: 'daily', time: '01:00' });
    expect(parseSchedule('30 22 * * 1')).toMatchObject({ kind: 'weekly', weekday: 1, time: '22:30' });
    expect(parseSchedule('0 2 * * 7')).toMatchObject({ kind: 'weekly', weekday: 0 });
    expect(parseSchedule('5 3 15 * *')).toMatchObject({ kind: 'monthly', monthDay: 15, time: '03:05' });
  });
  it('keeps anything else as custom', () => {
    for (const c of ['*/15 * * * *', '0 2 * * 1-5', '0 2 32 * *', '0 2 1 6 *', '0 2 1 * 1', 'nonsense']) {
      expect(parseSchedule(c).kind).toBe('custom');
      expect(describeSchedule(c)).toBeNull();
    }
  });
  it('writes valid cron that reads back the same', () => {
    const shapes = [
      { kind: 'daily', time: '01:00', weekday: 0, monthDay: 1, cron: '' },
      { kind: 'weekly', time: '23:45', weekday: 6, monthDay: 1, cron: '' },
      { kind: 'monthly', time: '00:05', weekday: 0, monthDay: 31, cron: '' },
      { kind: 'monthly', time: '00:05', weekday: 0, monthDay: 'L', cron: '' },
    ] as const;
    for (const s of shapes) {
      const cron = scheduleToCron(s);
      expect(isValidCron(cron)).toBe(true);
      expect(parseSchedule(cron)).toMatchObject({ kind: s.kind, time: s.time });
    }
    expect(scheduleToCron({ ...shapes[1] })).toBe('45 23 * * 6');
  });
  it('describes it for people', () => {
    expect(describeSchedule('0 1 * * *')).toBe('Every day at 01:00');
    expect(describeSchedule('0 2 * * 0')).toBe('Every Sunday at 02:00');
    expect(describeSchedule('0 2 5 * *')).toBe('On the 5th of every month at 02:00');
    expect(describeSchedule('0 2 L * *')).toBe('On the last day of every month at 02:00');
  });
  it('offers every day of the month and the last day', () => {
    expect(MONTH_DAY_OPTIONS).toHaveLength(32);
    expect(MONTH_DAY_OPTIONS[31]).toEqual({ value: 'L', label: 'on the last day' });
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
  });
});
