/**
 * Plain-language schedules for the cron settings (backup, directory sync). The setting is
 * still stored as a 5-field cron expression, so the server, its validation and the job
 * scheduler are unchanged; this only translates the common shapes to and from a form.
 * Anything else stays a "custom" schedule and is edited as cron.
 */
export type ScheduleKind = 'daily' | 'weekly' | 'monthly' | 'custom';

/** A day of the month, 1–31, or 'L' for the last day (cron's L, which the scheduler supports). */
export type MonthDay = number | 'L';

export interface Schedule {
  kind: ScheduleKind;
  /** HH:MM, 24-hour. */
  time: string;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  monthDay: MonthDay;
  /** The expression itself, for a custom schedule. */
  cron: string;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 1st, 2nd, 3rd, 4th … 31st. */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** Options for the day-of-month picker: the 1st to the 31st, then the last day. */
export const MONTH_DAY_OPTIONS: { value: string; label: string }[] = [
  ...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `on the ${ordinal(i + 1)}` })),
  { value: 'L', label: 'on the last day' },
];

/** Days that some months do not have: a run on one of them is skipped in those months. */
export const isShortMonthDay = (d: MonthDay) => typeof d === 'number' && d > 28;

const pad = (n: number) => String(n).padStart(2, '0');
const DEFAULTS = { time: '01:00', weekday: 0, monthDay: 1 as MonthDay };

export function parseSchedule(cron: string): Schedule {
  const expr = cron.trim().split(/\s+/).join(' ');
  const custom: Schedule = { kind: 'custom', ...DEFAULTS, cron: expr };
  const m = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}|L) \* (\*|\d)$/i.exec(expr);
  if (!m) return custom;
  const [minute, hour] = [Number(m[1]), Number(m[2])];
  if (minute > 59 || hour > 23) return custom;
  const base = { ...DEFAULTS, time: `${pad(hour)}:${pad(minute)}`, cron: expr };
  if (m[3] === '*' && m[4] === '*') return { ...base, kind: 'daily' };
  if (m[3] === '*') {
    const d = Number(m[4]);
    return d <= 7 ? { ...base, kind: 'weekly', weekday: d % 7 } : custom;
  }
  if (m[4] === '*') {
    if (m[3].toUpperCase() === 'L') return { ...base, kind: 'monthly', monthDay: 'L' };
    const d = Number(m[3]);
    return d >= 1 && d <= 31 ? { ...base, kind: 'monthly', monthDay: d } : custom;
  }
  return custom;
}

export function scheduleToCron(s: Schedule): string {
  if (s.kind === 'custom') return s.cron;
  const [hour, minute] = s.time.split(':').map(Number);
  const hm = `${Number.isFinite(minute) ? minute : 0} ${Number.isFinite(hour) ? hour : 0}`;
  if (s.kind === 'weekly') return `${hm} * * ${s.weekday}`;
  if (s.kind === 'monthly') return `${hm} ${s.monthDay} * *`;
  return `${hm} * * *`;
}

/** "Every Monday at 02:00", or null for a custom expression. */
export function describeSchedule(cron: string): string | null {
  const s = parseSchedule(cron);
  if (s.kind === 'daily') return `Every day at ${s.time}`;
  if (s.kind === 'weekly') return `Every ${WEEKDAYS[s.weekday]} at ${s.time}`;
  if (s.kind === 'monthly') {
    return s.monthDay === 'L'
      ? `On the last day of every month at ${s.time}`
      : `On the ${ordinal(s.monthDay)} of every month at ${s.time}`;
  }
  return null;
}
