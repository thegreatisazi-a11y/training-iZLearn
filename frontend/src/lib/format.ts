import { setExportTimezone } from '@izlearn/shared';

/**
 * Display helpers. All dates render as DD/MM/YY (Section 6), in the organisation's time
 * zone — System Configuration → System → Time zone (IST until the settings have loaded).
 *
 * The zone is fixed for everyone, not the viewer's local timezone: a training record must
 * read the same for everyone, and it must match the server-rendered exports and PDFs
 * (which use the same setting). Using the browser's zone meant a user abroad — or a laptop
 * with the wrong clock — saw different timestamps from the exported record of the same event.
 */
export const APP_TIMEZONE = 'Asia/Kolkata';

let displayTimezone = APP_TIMEZONE;
/** Called once the public settings have loaded (authStore). */
export function setDisplayTimezone(tz: string): void {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    displayTimezone = tz;
    setExportTimezone(tz);
  } catch { /* keep the previous zone */ }
}
export const getDisplayTimezone = () => displayTimezone;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The calendar parts of an instant in the display zone, regardless of the browser's zone. */
function istParts(value: string | Date): { y: number; m: number; d: number; hh: number; mm: number; ss: number } | null {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  // 'en-GB' + explicit timeZone gives the wall-clock fields in a stable order.
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: displayTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
  const out = { y: get('year'), m: get('month'), d: get('day'), hh: get('hour'), mm: get('minute'), ss: get('second') };
  return Object.values(out).some(Number.isNaN) ? null : out;
}

/** "Name (EMP-001)", or just the name for an account without an employee ID (e.g. the built-in administrator). */
export function personLabel(name?: string | null, employeeId?: string | null): string {
  return employeeId ? `${name ?? ''} (${employeeId})` : (name ?? '');
}

export function formatDate(value?: string | Date | null): string {
  if (!value) return '—';
  const p = istParts(value);
  if (!p) return '—';
  return `${pad(p.d)}/${pad(p.m)}/${pad(p.y % 100)}`;
}

export function formatDateTime(value?: string | Date | null): string {
  if (!value) return '—';
  const p = istParts(value);
  if (!p) return '—';
  return `${pad(p.d)}/${pad(p.m)}/${pad(p.y % 100)} ${pad(p.hh)}:${pad(p.mm)}`;
}

/** Audit timestamps need second-level precision while other screens keep HH:mm. */
export function formatDateTimeSeconds(value?: string | Date | null): string {
  if (!value) return '—';
  const p = istParts(value);
  if (!p) return '—';
  return `${pad(p.d)}/${pad(p.m)}/${pad(p.y % 100)} ${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}`;
}

/** For <input type="date"> values (yyyy-mm-dd) — the calendar day in the display zone. */
export function toDateInput(value?: string | Date | null): string {
  if (!value) return '';
  const p = istParts(value);
  if (!p) return '';
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** Today as yyyy-mm-dd in local time — for <input type="date"> min/max bounds. */
export function todayInput(): string {
  return toDateInput(new Date());
}
