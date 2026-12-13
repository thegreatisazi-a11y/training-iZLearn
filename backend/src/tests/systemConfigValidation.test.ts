import {
  DEFAULT_SYSTEM_CONFIG, SYSTEM_CONFIG_FIELDS, bulkUpdateConfigSchema, isConfigFieldActive, isValidCron, normalizeConfigValue,
} from '@izlearn/shared';

// Every System Configuration save is checked against the field definitions; before this,
// any key and any string were accepted ("abc" attempts, "foo" time zone, "yes" switches).
const ok = (key: string, value: string) => normalizeConfigValue(key, value);
const bad = (key: string, value: string) => expect(() => normalizeConfigValue(key, value)).toThrow();

describe('System Configuration value rules', () => {
  it('refuses keys that are not settings', () => {
    bad('smtp.hostname', 'mail');
    expect(bulkUpdateConfigSchema.safeParse({ items: [{ key: 'made.up', value: '1' }], reasonForChange: 'testing it' }).success).toBe(false);
  });

  it('every default passes its own rule (or is a deliberately empty optional value)', () => {
    for (const f of SYSTEM_CONFIG_FIELDS) {
      if (f.type === 'ldapUrl' || f.hidden) continue;
      expect(() => normalizeConfigValue(f.key, f.default)).not.toThrow();
    }
    expect(Object.keys(DEFAULT_SYSTEM_CONFIG)).toEqual(SYSTEM_CONFIG_FIELDS.map((f) => f.key));
  });

  it('keeps whole numbers inside their range', () => {
    expect(ok('auth.max_failed_attempts', ' 3 ')).toBe('3');
    bad('auth.max_failed_attempts', '0'); // 0 locked the account on the first wrong password
    bad('auth.max_failed_attempts', 'abc');
    bad('session.timeout_minutes', '1.5');
    bad('password.min_length', '4');
    expect(ok('password.expiry_days', '0')).toBe('0'); // 0 = never expires
    bad('assessment.default_question_count', '0');
  });

  it('accepts only on/off for switches', () => {
    expect(ok('ldap.enabled', 'true')).toBe('true');
    bad('ldap.enabled', 'yes');
  });

  it('checks cron expressions, time zones and lists', () => {
    expect(isValidCron('0 2 * * *')).toBe(true);
    expect(isValidCron('*/15 8-18 * * mon-fri')).toBe(true);
    expect(isValidCron('0 2 * *')).toBe(false);
    expect(isValidCron('61 2 * * *')).toBe(false);
    bad('backup.cron_expression', 'every night');
    expect(ok('system.timezone', 'Europe/London')).toBe('Europe/London');
    bad('system.timezone', 'foo'); // used to break every export and PDF
    expect(ok('reminder.days_before_due', '1, 7,3,3')).toBe('7,3,1');
    bad('reminder.days_before_due', '7,-1');
  });

  it('checks addresses', () => {
    expect(ok('security.allowed_ip_ranges', '10.1.0.0/16, 192.168.1., 203.0.113.7')).toBe('10.1.0.0/16,192.168.1.,203.0.113.7');
    bad('security.allowed_ip_ranges', '10.1.0.0/40');
    bad('security.allowed_ip_ranges', 'corp-network');
    expect(ok('security.allowed_origins', 'https://izlearn.corp.local/')).toBe('https://izlearn.corp.local');
    bad('security.allowed_origins', 'https://izlearn.corp.local/app');
    expect(ok('smtp.from', 'izLearn <no-reply@corp.local>')).toBe('izLearn <no-reply@corp.local>');
    bad('smtp.from', 'no-reply');
    bad('smtp.host', 'https://mail.corp.local');
    bad('ldap.url', 'dc01.corp.local');
    expect(ok('ldap.url', 'ldaps://dc01.corp.local:636')).toBe('ldaps://dc01.corp.local:636');
    bad('org.logo_path', '/assets/logo.png'); // a path Chromium could never load
  });

  it('allows clearing optional values but not required ones', () => {
    expect(ok('smtp.password', '')).toBe('');
    bad('org.name', '  ');
  });
});

// A setting that only matters while another is on (LDAP fields, backup schedule, SMTP
// details) is greyed out on the settings page; this decides it.
describe('last day of the month in schedules', () => {
  it('accepts L as the day of month only', () => {
    expect(isValidCron('0 1 L * *')).toBe(true);
    expect(normalizeConfigValue('backup.cron_expression', '0 1 l * *')).toBe('0 1 L * *');
    expect(isValidCron('0 1 * * L')).toBe(false);
    expect(isValidCron('L 1 * * *')).toBe(false);
  });
});

describe('due-date reminder switch', () => {
  it('reminder days are greyed out while reminders are off, and required while on', () => {
    expect(isConfigFieldActive('reminder.days_before_due', { 'reminder.enabled': 'false' })).toBe(false);
    expect(() => normalizeConfigValue('reminder.days_before_due', '')).toThrow(/cannot be left empty/);
    expect(normalizeConfigValue('reminder.enabled', 'false')).toBe('false');
  });
});

describe('dependent settings', () => {
  it('needs its switch on', () => {
    expect(isConfigFieldActive('backup.cron_expression', { 'backup.auto_enabled': 'false' })).toBe(false);
    expect(isConfigFieldActive('backup.cron_expression', { 'backup.auto_enabled': 'true' })).toBe(true);
    expect(isConfigFieldActive('ldap.sync_cron', { 'ldap.enabled': 'false' })).toBe(false);
  });
  it('needs a text dependency filled in, all the way up the chain', () => {
    expect(isConfigFieldActive('smtp.port', { 'smtp.host': '  ' })).toBe(false);
    expect(isConfigFieldActive('smtp.password', { 'smtp.host': 'mail', 'smtp.user': '' })).toBe(false);
    expect(isConfigFieldActive('smtp.password', { 'smtp.host': '', 'smtp.user': 'svc' })).toBe(false);
    expect(isConfigFieldActive('smtp.password', { 'smtp.host': 'mail', 'smtp.user': 'svc' })).toBe(true);
  });
  it('is never blocked by a dependency that is not loaded, and fields without one are always active', () => {
    expect(isConfigFieldActive('smtp.port', {})).toBe(true);
    expect(isConfigFieldActive('org.name', { 'ldap.enabled': 'false' })).toBe(true);
  });
  it('every dependency names a real setting', () => {
    const keys = new Set(SYSTEM_CONFIG_FIELDS.map((f) => f.key));
    for (const f of SYSTEM_CONFIG_FIELDS) if (f.dependsOn) expect(keys.has(f.dependsOn)).toBe(true);
  });
});
