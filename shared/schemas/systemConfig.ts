import { z } from 'zod';
import { nonEmptyString, reasonForChange } from './common';

/** Per-file policy in MiB; zero deliberately means unlimited. */
export function parseUploadLimitBytes(value: string): number {
  const mb = Number(value.trim());
  const bytes = Math.floor(mb * 1024 * 1024);
  if (!value.trim() || !Number.isFinite(mb) || mb < 0 || !Number.isSafeInteger(bytes) || (mb > 0 && bytes < 1)) {
    throw new Error('Upload size must be a non-negative number in MB. Use 0 for no limit.');
  }
  return bytes;
}

export const updateConfigSchema = z.object({
  value: z.string(),
  reasonForChange,
});
export type UpdateConfigInput = z.infer<typeof updateConfigSchema>;

/**
 * Every System Configuration setting, in one place: what it is, how it is entered, the
 * values it accepts and its default. The server validates every save against this, and
 * the settings page renders each field from it, so the two can never disagree and an
 * unknown or malformed value is refused instead of silently falling back.
 */
export type ConfigFieldType =
  | 'integer' | 'decimal' | 'boolean' | 'text' | 'secret' | 'emailFrom' | 'host' | 'cron' | 'timezone'
  | 'dayList' | 'ipList' | 'originList' | 'ldapUrl' | 'image';

export interface ConfigField {
  key: string;
  group: ConfigGroup;
  label: string;
  description: string;
  type: ConfigFieldType;
  default: string;
  min?: number;
  max?: number;
  /** May not be left empty. */
  required?: boolean;
  /** Not shown on the settings page (deployment-owned). */
  hidden?: boolean;
  /** Shown next to the value, e.g. "minutes". */
  unit?: string;
  /**
   * Only meaningful while another setting is in use: a switch that is on, or a value that
   * is not empty. The settings page greys the field out otherwise (see isConfigFieldActive).
   */
  dependsOn?: string;
}

export const CONFIG_GROUPS = {
  password: 'Password Policy',
  session: 'Session',
  auth: 'Sign-in Lockout',
  reminder: 'Reminders',
  org: 'Organisation',
  system: 'System',
  ldap: 'LDAP / Active Directory',
  smtp: 'Email (SMTP)',
  backup: 'Backup',
  upload: 'Uploads',
  security: 'Network Security',
  assessment: 'Assessments',
  material: 'Training Material',
} as const;
export type ConfigGroup = keyof typeof CONFIG_GROUPS;

const F = (key: string, type: ConfigFieldType, label: string, description: string, def: string, extra: Partial<ConfigField> = {}): ConfigField =>
  ({ key, group: key.split('.')[0] as ConfigGroup, type, label, description, default: def, ...extra });
const LDAP_ON = { dependsOn: 'ldap.enabled' };
const SMTP_ON = { dependsOn: 'smtp.host' };

export const SYSTEM_CONFIG_FIELDS: ConfigField[] = [
  F('password.min_length', 'integer', 'Minimum length', 'Minimum number of characters in a login or signature password. Passwords also need an uppercase letter, a lowercase letter, a digit and a special character.', '8', { min: 8, max: 128, unit: 'characters' }),
  F('password.expiry_days', 'integer', 'Password expiry', 'Days after which a user must choose a new login password at their next sign-in. 0 means passwords never expire. Not applied while sign-in uses Active Directory.', '90', { min: 0, max: 3650, unit: 'days' }),
  F('password.history_count', 'integer', 'Password history', 'Number of previous passwords that may not be reused. 0 allows any previous password.', '5', { min: 0, max: 24, unit: 'passwords' }),
  F('session.timeout_minutes', 'integer', 'Inactivity lock', 'Minutes without activity after which the screen locks and the password must be entered again. Enforced by the server as well as the browser.', '15', { min: 1, max: 480, unit: 'minutes' }),
  F('auth.max_failed_attempts', 'integer', 'Failed sign-ins before lockout', 'Wrong passwords in a row (at sign-in or when unlocking the screen) before the account is locked.', '5', { min: 1, max: 20, unit: 'attempts' }),
  F('auth.lockout_minutes', 'integer', 'Lockout duration', 'How long a locked account stays locked.', '30', { min: 1, max: 1440, unit: 'minutes' }),
  F('reminder.enabled', 'boolean', 'Due-date reminders', 'Send learners a reminder email before a training is due. Overdue notices are sent either way.', 'true'),
  F('reminder.days_before_due', 'dayList', 'Reminder days', 'Days before the due date on which a reminder is sent, separated by commas (for example 7,3,1).', '7,3,1', { min: 1, max: 365, required: true, dependsOn: 'reminder.enabled' }),
  F('org.name', 'text', 'Organisation name', 'Shown on reports, certificates, printed documents and emails.', 'izLearn Pharmaceuticals Ltd.', { required: true, max: 200 }),
  F('org.logo_path', 'image', 'Organisation logo', 'Printed on reports, certificates and documents. Upload a PNG or JPEG (up to 1 MB), or enter an https:// address.', '', { max: 2000 }),
  F('org.signatory_name', 'text', 'Signatory name', 'Name of the authorised signatory printed on certificates that do not use a certificate template.', 'Head of Quality Assurance', { max: 200 }),
  F('org.signatory_title', 'text', 'Signatory title', 'Title printed under the signatory name on those certificates.', 'QA Director', { max: 200 }),
  F('system.timezone', 'timezone', 'Time zone', 'Time zone for every date and time shown, printed, exported or emailed, for "today" in due dates and reminders, and for the backup and directory-sync schedules.', 'Asia/Kolkata', { required: true }),
  F('ldap.enabled', 'boolean', 'Sign in with Active Directory', 'When on, login passwords are checked against Active Directory and the directory sync runs on its schedule.', 'false'),
  F('ldap.url', 'ldapUrl', 'Directory server', 'Address of the directory server, for example ldaps://dc01.corp.local:636. Use ldaps:// so passwords are not sent in clear.', 'ldaps://ad.example.com:636', { max: 500, ...LDAP_ON }),
  F('ldap.base_dn', 'text', 'Base DN', 'Where users are searched, for example OU=Staff,DC=corp,DC=local.', 'dc=example,dc=com', { max: 500, ...LDAP_ON }),
  F('ldap.upn_suffix', 'text', 'Sign-in domain', 'Domain added to a username to sign in (user@domain), for example corp.local. Left empty, it is taken from the DC= parts of the base DN.', '', { max: 253, ...LDAP_ON }),
  F('ldap.bind_dn', 'text', 'Service account DN', 'Account used to search the directory, for example CN=svc-izlearn,OU=Service,DC=corp,DC=local.', 'cn=service,dc=example,dc=com', { max: 500, ...LDAP_ON }),
  F('ldap.bind_password', 'secret', 'Service account password', 'Password of the service account. It is never shown again after saving.', '', { max: 500, ...LDAP_ON }),
  F('ldap.sync_cron', 'cron', 'Directory sync schedule', 'How often user accounts are checked against the directory, in the organisation time zone. Accounts disabled or removed in the directory are deactivated here.', '0 2 * * *', LDAP_ON),
  F('smtp.host', 'host', 'Mail server', 'Host name or address of the SMTP server. Leave empty to stop sending email.', 'localhost', { max: 253 }),
  F('smtp.port', 'integer', 'Port', '465 uses TLS from the start; other ports (587, 25) upgrade with STARTTLS.', '587', { min: 1, max: 65535, ...SMTP_ON }),
  F('smtp.require_tls', 'boolean', 'Require encryption', 'On: email is sent only over an encrypted connection; if the mail server cannot encrypt, the email is not sent. Off: email is also sent unencrypted when the server cannot encrypt. Turn off only for an internal mail relay that has no encryption.', 'true', SMTP_ON),
  F('smtp.user', 'text', 'Username', 'SMTP username. Leave empty for a relay that needs no sign-in.', '', { max: 320, ...SMTP_ON }),
  F('smtp.password', 'secret', 'Password', 'SMTP password. It is never shown again after saving.', '', { max: 500, dependsOn: 'smtp.user' }),
  F('smtp.from', 'emailFrom', 'From address', 'Sender of every email, as name@domain or Display Name <name@domain>.', 'izLearn <no-reply@example.com>', { required: true, max: 320, ...SMTP_ON }),
  F('backup.auto_enabled', 'boolean', 'Automatic backups', 'Run a complete backup on the schedule below.', 'true'),
  F('backup.cron_expression', 'cron', 'Backup schedule', 'How often the automatic backup runs, in the organisation time zone.', '0 1 * * *', { dependsOn: 'backup.auto_enabled' }),
  F('backup.destination_path', 'text', 'Backup destination', 'Legacy setting; complete backup destination is configured by BACKUP_DESTINATION', '/app/backups', { hidden: true }),
  F('upload.max_size_mb', 'decimal', 'Maximum file size', 'Maximum size per uploaded file in MB, including documents, materials, Excel imports and backup bundles. 0 means no limit.', '0', { min: 0, unit: 'MB' }),
  F('security.allowed_origins', 'originList', 'Allowed web addresses', 'Extra addresses the web application may be opened from, separated by commas (for example https://izlearn.corp.local). The address set at deployment is always allowed.', 'http://localhost:5173', { max: 4000 }),
  F('security.allowed_ip_ranges', 'ipList', 'Allowed networks', 'Client addresses allowed to use the application, separated by commas: an exact address (10.1.2.3), a network in CIDR form (10.1.0.0/16) or a prefix ending in a dot (10.1.). Empty allows every address.', '', { max: 4000 }),
  F('assessment.default_question_count', 'integer', 'Default questions per assessment', 'Questions drawn for a course that does not set its own number. Mandatory questions are always included.', '10', { min: 1, max: 500, unit: 'questions' }),
  F('assessment.require_assignment', 'boolean', 'Assigned learners only', 'On: a learner can take a course’s assessment, or mark a reading-only course complete, only when that course is assigned to them. Off: anyone who can open a course can take its assessment.', 'false'),
  F('material.lock_after_completion', 'boolean', 'Lock material after completion', 'A learner can no longer open a course’s material once they have completed it, until it is assigned to them again (refresher or new version).', 'false'),
];

export const SYSTEM_CONFIG_FIELD: Record<string, ConfigField> = Object.fromEntries(SYSTEM_CONFIG_FIELDS.map((f) => [f.key, f]));

/** Keys whose value is never returned by the API or written to the audit trail. */
export const isSecretConfigKey = (key: string) => SYSTEM_CONFIG_FIELD[key]?.type === 'secret';

/**
 * Whether a setting is in use given the current values: every setting it depends on (and
 * theirs, in turn) is switched on or filled in. A dependency missing from `values` does not
 * block. Settings that are not in use keep their stored value; they simply cannot be edited.
 */
export function isConfigFieldActive(key: string, values: Record<string, string | undefined>, seen = new Set<string>()): boolean {
  const dep = SYSTEM_CONFIG_FIELD[key]?.dependsOn;
  if (!dep || seen.has(dep)) return true;
  seen.add(dep);
  const v = values[dep];
  if (v === undefined) return true;
  const on = SYSTEM_CONFIG_FIELD[dep]?.type === 'boolean' ? v === 'true' : v.trim() !== '';
  return on && isConfigFieldActive(dep, values, seen);
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

/** One allow-list entry: exact IPv4/IPv6, IPv4 CIDR, or a prefix ending in "." or ":". */
export function isValidIpRule(rule: string): boolean {
  if (rule.includes('/')) {
    const [ip, bits] = rule.split('/');
    return IPV4.test(ip) && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
  }
  if (rule.endsWith('.')) return /^(\d{1,3}\.){1,3}$/.test(rule) && rule.slice(0, -1).split('.').every((o) => Number(o) <= 255);
  if (rule.endsWith(':')) return IPV6.test(rule);
  return IPV4.test(rule) || (rule.includes(':') && IPV6.test(rule));
}

const CRON_RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const CRON_NAMES: Record<number, string[]> = {
  3: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  4: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
};

/**
 * A standard 5-field cron expression (minute hour day-of-month month day-of-week). The
 * day of month may also be L, the last day of the month, which the job scheduler
 * (cron-parser) supports.
 */
export function isValidCron(expr: string): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((field, i) => {
    if (i === 2 && field.toUpperCase() === 'L') return true;
    const [lo, hi] = CRON_RANGES[i];
    const num = (t: string) => {
      const named = CRON_NAMES[i]?.indexOf(t.toLowerCase()) ?? -1;
      const n = named >= 0 ? named + (i === 3 ? 1 : 0) : /^\d+$/.test(t) ? Number(t) : NaN;
      return n >= lo && n <= hi ? n : NaN;
    };
    return field.split(',').every((part) => {
      const [range, step] = part.split('/');
      if (step !== undefined && !(/^\d+$/.test(step) && Number(step) > 0)) return false;
      if (range === '*') return true;
      const [a, b] = range.split('-');
      if (Number.isNaN(num(a))) return false;
      return b === undefined || (!Number.isNaN(num(b)) && num(a) <= num(b));
    });
  });
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

const splitList = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Check one value against its field. Returns the value as it should be stored (trimmed,
 * lists tidied) or throws an Error whose message is shown to the administrator.
 */
export function normalizeConfigValue(key: string, raw: string): string {
  const field = SYSTEM_CONFIG_FIELD[key];
  if (!field) throw new Error(`"${key}" is not a System Configuration setting.`);
  const name = `${CONFIG_GROUPS[field.group]} → ${field.label}`;
  const value = field.type === 'secret' ? raw : raw.trim();
  const fail = (why: string): never => { throw new Error(`${name}: ${why}`); };
  if (field.required && !value) fail('this setting is required and cannot be left empty.');
  if (field.max !== undefined && ['text', 'secret', 'emailFrom', 'host', 'originList', 'ipList', 'image', 'ldapUrl'].includes(field.type) && value.length > field.max) {
    fail(`at most ${field.max} characters.`);
  }
  switch (field.type) {
    case 'integer': {
      if (!/^\d+$/.test(value)) fail('enter a whole number.');
      const n = Number(value);
      if ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
        fail(`enter a number from ${field.min} to ${field.max}.`);
      }
      return String(n);
    }
    case 'decimal':
      try { parseUploadLimitBytes(value); } catch (e) { fail((e as Error).message); }
      return value;
    case 'boolean':
      if (value !== 'true' && value !== 'false') fail('must be on or off.');
      return value;
    case 'dayList': {
      const items = splitList(value);
      if (!items.length) fail('enter at least one number of days.');
      const days = items.map((d) => (/^\d+$/.test(d) ? Number(d) : NaN));
      if (days.some((d) => Number.isNaN(d) || d < (field.min ?? 1) || d > (field.max ?? 365))) {
        fail(`enter whole numbers of days from ${field.min} to ${field.max}, separated by commas.`);
      }
      return [...new Set(days)].sort((a, b) => b - a).join(',');
    }
    case 'cron':
      if (!isValidCron(value)) fail('enter a 5-field cron expression, for example "0 2 * * *" (02:00 every day).');
      return value.split(/\s+/).map((f, i) => (i === 2 && f.toUpperCase() === 'L' ? 'L' : f)).join(' ');
    case 'timezone':
      if (!isValidTimeZone(value)) fail('enter an IANA time zone, for example Asia/Kolkata or Europe/London.');
      return value;
    case 'emailFrom': {
      const m = /^(?:[^<>]*<([^<>\s]+)>|([^<>\s]+))$/.exec(value);
      const address = m?.[1] ?? m?.[2] ?? '';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) fail('enter name@domain or Display Name <name@domain>.');
      return value;
    }
    case 'host':
      if (value && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(value) && !/^\[?[0-9a-f:]+\]?$/i.test(value)) fail('enter a host name or IP address, without http:// or a port.');
      return value;
    case 'ldapUrl':
      if (value && !/^ldaps?:\/\/[^\s/]+\/?$/i.test(value)) fail('enter ldaps://host:port or ldap://host:port.');
      return value;
    case 'originList': {
      const items = splitList(value).map((o) => o.replace(/\/+$/, ''));
      const bad = items.find((o) => !/^https?:\/\/[^\s/]+$/i.test(o));
      if (bad) fail(`"${bad}" is not a web address like https://izlearn.corp.local (no path).`);
      return [...new Set(items)].join(',');
    }
    case 'ipList': {
      const items = splitList(value);
      const bad = items.find((r) => !isValidIpRule(r));
      if (bad) fail(`"${bad}" is not an address, a CIDR network (10.1.0.0/16) or a prefix ending in a dot (10.1.).`);
      return [...new Set(items)].join(',');
    }
    case 'image':
      if (value && !/^https:\/\//i.test(value) && !/^branding\/logo(?:-[0-9a-f-]{36})?\.(png|jpe?g)$/.test(value)) fail('upload an image, or enter an https:// address.');
      return value;
    default:
      return value;
  }
}

export const bulkUpdateConfigSchema = z.object({
  items: z.array(z.object({ key: nonEmptyString, value: z.string() }).superRefine((item, ctx) => {
    try { normalizeConfigValue(item.key, item.value); }
    catch (error) { ctx.addIssue({ code: 'custom', path: ['value'], message: (error as Error).message }); }
  })).min(1),
  reasonForChange,
});
export type BulkUpdateConfigInput = z.infer<typeof bulkUpdateConfigSchema>;

/** Canonical config keys with defaults — seeded on first run. */
export const DEFAULT_SYSTEM_CONFIG: Record<string, { value: string; description: string }> = Object.fromEntries(
  SYSTEM_CONFIG_FIELDS.map((f) => [f.key, { value: f.default, description: f.description }]),
);

/**
 * The settings every signed-in user's browser needs (not secret): served by
 * GET /api/system-config/public so the screen lock, the time zone and the course form's
 * default question count follow System Configuration rather than a built-in value.
 */
export interface PublicSystemSettings {
  timezone: string;
  sessionTimeoutMinutes: number;
  passwordMinLength: number;
  defaultQuestionCount: number;
  /** org.name, for on-screen previews of what is printed (e.g. the certificate designer). */
  orgName: string;
}
