import { EventEmitter } from 'events';
import { prisma } from '../config/prisma';
import { APP_TIMEZONE, setDisplayTimezone } from '../utils/dateUtils';
import {
  DEFAULT_SYSTEM_CONFIG, SYSTEM_CONFIG_FIELDS, isSecretConfigKey, isValidTimeZone, normalizeConfigValue,
  type PublicSystemSettings,
} from '@izlearn/shared';
import { AppError } from '../utils/response';
import { auditedTransaction, type AuditEntryInput } from '../middlewares/auditTrail.middleware';

/** In-memory cache of config values (invalidated on every write). */
let cache: Map<string, string> | null = null;

/**
 * Emits 'changed' with the list of keys after a save, so parts that hold on to a value
 * (the job scheduler) apply it at once instead of at the next restart.
 */
export const configEvents = new EventEmitter();

async function load(): Promise<Map<string, string>> {
  if (cache) return cache;
  const rows = await prisma.systemConfig.findMany();
  cache = new Map(rows.map((r) => [r.key, r.value]));
  // Every server-side date formatter follows the configured zone; a stored value that is
  // not a real zone falls back rather than breaking every export and PDF.
  const tz = cache.get('system.timezone') ?? DEFAULT_SYSTEM_CONFIG['system.timezone'].value;
  setDisplayTimezone(isValidTimeZone(tz) ? tz : APP_TIMEZONE);
  return cache;
}

export function invalidateConfigCache(): void {
  cache = null;
}

export async function getConfig(key: string): Promise<string> {
  const c = await load();
  return c.get(key) ?? DEFAULT_SYSTEM_CONFIG[key]?.value ?? '';
}

export async function getNumber(key: string, fallback = 0): Promise<number> {
  const v = await getConfig(key);
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export async function getBool(key: string, fallback = false): Promise<boolean> {
  const v = (await getConfig(key)).toLowerCase();
  if (v === '') return fallback;
  return v === 'true';
}

export async function getList(key: string): Promise<string[]> {
  const v = await getConfig(key);
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface ConfigListItem {
  key: string;
  value: string;
  /** For a secret: whether one is stored (its value is never returned). */
  hasValue: boolean;
  updatedAt: Date | null;
  updatedBy: string | null;
}

/**
 * Every setting the page shows — the full catalog, not only the rows that happen to exist
 * (a key added in a later release used to stay invisible until something wrote it).
 * Secret values are never returned.
 */
export async function listConfig(): Promise<ConfigListItem[]> {
  const rows = new Map((await prisma.systemConfig.findMany()).map((r) => [r.key, r]));
  return SYSTEM_CONFIG_FIELDS.filter((f) => !f.hidden).map((f) => {
    const row = rows.get(f.key);
    const value = row?.value ?? f.default;
    return {
      key: f.key,
      value: isSecretConfigKey(f.key) ? '' : value,
      hasValue: value !== '',
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
}

/** What the audit trail may hold for a value: secrets only as set / cleared. */
const auditValue = (key: string, value: string | undefined) =>
  isSecretConfigKey(key) ? (value ? '***REDACTED***' : '(empty)') : value ?? null;

/**
 * Update one or more settings. Each value is checked against its field and stored in its
 * tidy form; unknown keys are refused. All rows and their CONFIG_CHANGE audit entries are
 * written in one transaction (the reason comes from the request), and secrets never reach
 * the audit trail in clear.
 */
export async function updateConfig(
  items: Array<{ key: string; value: string }>,
  updatedBy: string,
  context: { requesterIp?: string } = {},
) {
  const next = new Map<string, string>();
  for (const item of items) {
    try { next.set(item.key, normalizeConfigValue(item.key, item.value)); }
    catch (error) { throw AppError.badRequest((error as Error).message); }
  }
  const ipRules = next.get('security.allowed_ip_ranges');
  if (ipRules && context.requesterIp && !ipAllowed(context.requesterIp, ipRules.split(','))) {
    throw AppError.badRequest(
      `Network Security → Allowed networks: your own address (${normalizeIp(context.requesterIp)}) is not in the list, so saving it would lock you out. Add it first.`,
    );
  }

  const stored = new Map((await prisma.systemConfig.findMany({ where: { key: { in: [...next.keys()] } } })).map((r) => [r.key, r]));
  const changed = [...next].filter(([key, value]) => (stored.get(key)?.value ?? DEFAULT_SYSTEM_CONFIG[key].value) !== value);
  if (changed.length) {
    await auditedTransaction(prisma, async (tx) => {
      const audits: AuditEntryInput[] = [];
      for (const [key, value] of changed) {
        const row = await tx.systemConfig.upsert({
          where: { key },
          update: { value, updatedBy },
          create: { key, value, updatedBy, description: DEFAULT_SYSTEM_CONFIG[key].description },
        });
        audits.push({
          action: 'CONFIG_CHANGE', entityType: 'SystemConfig', entityId: row.key,
          oldValue: { key, value: auditValue(key, stored.get(key)?.value ?? DEFAULT_SYSTEM_CONFIG[key].value) },
          newValue: { key, value: auditValue(key, value) },
        });
      }
      return { result: null, audits };
    });
  }
  invalidateConfigCache();
  if (next.has('org.logo_path')) (await import('./branding.service')).forgetLogo();
  await load();
  if (changed.length) configEvents.emit('changed', changed.map(([key]) => key));
  return listConfig();
}

// --- Network allow-list matching (shared by the middleware and the self-lockout check) ---

export function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

/**
 * Does `ip` match one of the rules? A rule is an exact address, an IPv4 CIDR network, or
 * a prefix that ends in "." or ":". A rule without one of those is EXACT: "192.168.1.1"
 * once also admitted 192.168.1.10–19 and .100–199, because every rule was a prefix.
 */
export function ipAllowed(rawIp: string, rules: string[]): boolean {
  const ip = normalizeIp(rawIp);
  return rules.some((rule) => {
    const r = rule.trim();
    if (!r) return false;
    if (r.includes('/')) {
      const [base, bitsText] = r.split('/');
      const addr = ipv4ToInt(ip);
      const net = ipv4ToInt(base);
      const bits = Number(bitsText);
      if (addr === null || net === null) return false;
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (addr & mask) === (net & mask);
    }
    if (r.endsWith('.') || r.endsWith(':')) return ip.toLowerCase().startsWith(r.toLowerCase());
    return ip.toLowerCase() === r.toLowerCase();
  });
}

/** Convenience bundle of the password policy values. */
export async function getPasswordPolicy() {
  return {
    minLength: await getNumber('password.min_length', 8),
    expiryDays: await getNumber('password.expiry_days', 90),
    historyCount: await getNumber('password.history_count', 5),
  };
}

export async function getAuthPolicy() {
  return {
    maxFailedAttempts: Math.max(1, await getNumber('auth.max_failed_attempts', 5)),
    lockoutMinutes: Math.max(1, await getNumber('auth.lockout_minutes', 30)),
    sessionTimeoutMinutes: Math.max(1, await getNumber('session.timeout_minutes', 15)),
  };
}

/** The display time zone, always a real one. */
export async function getTimezone(): Promise<string> {
  const tz = await getConfig('system.timezone');
  return isValidTimeZone(tz) ? tz : APP_TIMEZONE;
}

/** What every signed-in browser needs (see PublicSystemSettings). */
export async function getPublicSettings(): Promise<PublicSystemSettings> {
  const auth = await getAuthPolicy();
  return {
    timezone: await getTimezone(),
    sessionTimeoutMinutes: auth.sessionTimeoutMinutes,
    passwordMinLength: (await getPasswordPolicy()).minLength,
    defaultQuestionCount: Math.max(1, await getNumber('assessment.default_question_count', 10)),
    orgName: await getConfig('org.name'),
  };
}

export async function getOrgInfo() {
  return {
    name: await getConfig('org.name'),
    // A data: URI or https:// address renderers can use as-is, or '' for no logo.
    // (Loaded lazily: branding pulls in file storage, which this module must not need at load time.)
    logoPath: await (await import('./branding.service')).resolveLogo(await getConfig('org.logo_path')),
    signatoryName: await getConfig('org.signatory_name'),
    signatoryTitle: await getConfig('org.signatory_title'),
    timezone: await getTimezone(),
  };
}
