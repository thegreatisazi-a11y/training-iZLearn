import { EventEmitter } from 'events';
import ldap from 'ldapjs';
import { prisma } from '../config/prisma';
import { authenticate, bindNameFor, domainFromBaseDn, escapeLdapFilter, syncActiveDirectory } from '../services/ldap.service';
import { holdsSystemRole } from '../utils/accessScope';

let directory: string[] = [];
let bindCalls: Array<[string, string]> = [];
jest.mock('ldapjs', () => ({ __esModule: true, default: { createClient: jest.fn() } }));
jest.mock('../config/prisma', () => ({ prisma: { user: { findMany: jest.fn(), update: jest.fn() } } }));
jest.mock('../config/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../utils/accessScope', () => ({ holdsSystemRole: jest.fn(async () => false) }));
const settings: Record<string, string> = { 'ldap.enabled': 'true', 'ldap.url': 'ldaps://dc01:636', 'ldap.base_dn': 'OU=Staff,DC=corp,DC=local', 'ldap.upn_suffix': '' };
jest.mock('../services/systemConfig.service', () => ({
  getConfig: jest.fn(async (k: string) => settings[k] ?? ''),
  getBool: jest.fn(async (k: string) => settings[k] === 'true'),
}));

function fakeClient() {
  const client: any = new EventEmitter();
  client.bind = (dn: string, pw: string, cb: (e: Error | null) => void) => { bindCalls.push([dn, pw]); cb(pw === 'right' || pw === 'svc' ? null : new Error('invalid')); };
  client.search = (_base: string, _opts: unknown, cb: (e: Error | null, res: EventEmitter) => void) => {
    const res = new EventEmitter();
    cb(null, res);
    setImmediate(() => {
      for (const name of directory) res.emit('searchEntry', { pojo: { attributes: [{ type: 'sAMAccountName', values: [name] }] } });
      res.emit('end');
    });
  };
  client.unbind = (cb: () => void) => cb();
  client.destroy = () => undefined;
  return client;
}

const db = prisma as any;
const users = (names: string[]) => names.map((n) => ({ id: n, windowsUsername: n }));
beforeEach(() => {
  jest.clearAllMocks();
  bindCalls = [];
  jest.mocked(ldap.createClient).mockImplementation(() => fakeClient());
  settings['ldap.bind_password'] = 'svc';
});

describe('LDAP sign-in', () => {
  it('binds as user@domain (it used user@<base DN>, which no directory accepts)', async () => {
    expect(domainFromBaseDn('OU=Staff,DC=corp,DC=local')).toBe('corp.local');
    expect(bindNameFor('jdoe', { upnSuffix: '', baseDn: 'OU=Staff,DC=corp,DC=local' })).toBe('jdoe@corp.local');
    expect(bindNameFor('jdoe', { upnSuffix: 'isazi.biz', baseDn: 'DC=corp,DC=local' })).toBe('jdoe@isazi.biz');
    expect(bindNameFor('CORP\\jdoe', { upnSuffix: '', baseDn: 'DC=corp,DC=local' })).toBe('CORP\\jdoe');
    await expect(authenticate('jdoe', 'right')).resolves.toBe(true);
    expect(bindCalls[0]).toEqual(['jdoe@corp.local', 'right']);
    await expect(authenticate('jdoe', 'wrong')).resolves.toBe(false);
  });

  it('never accepts an empty password (an unauthenticated bind succeeds on many directories)', async () => {
    await expect(authenticate('jdoe', '')).resolves.toBe(false);
    expect(bindCalls).toEqual([]);
  });

  it('escapes filter characters, NUL included', () => {
    expect(escapeLdapFilter('a*(b)\\\x00')).toBe('a\\2a\\28b\\29\\5c\\00');
  });
});

describe('directory sync safeguards', () => {
  it('deactivates only accounts no longer in the directory', async () => {
    directory = ['ann', 'bob', 'cat', 'dan', 'eve'];
    db.user.findMany.mockResolvedValue(users(['ann', 'bob', 'cat', 'dan', 'eve', 'gone']));
    await expect(syncActiveDirectory()).resolves.toEqual({ deactivated: 1 });
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'gone' }, data: { isActive: false } });
  });

  it('deactivates nobody when the directory returns no accounts (wrong base DN)', async () => {
    directory = [];
    db.user.findMany.mockResolvedValue(users(['ann', 'bob']));
    const out = await syncActiveDirectory();
    expect(out.deactivated).toBe(0);
    expect(out.skippedReason).toMatch(/no active accounts/);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('deactivates nobody when the answer would remove more than a quarter of accounts', async () => {
    directory = ['ann', 'bob'];
    db.user.findMany.mockResolvedValue(users(['ann', 'bob', 'cat', 'dan']));
    expect((await syncActiveDirectory()).skippedReason).toMatch(/quarter/);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('never deactivates a holder of the built-in administrator role', async () => {
    directory = ['ann', 'bob', 'cat', 'dan', 'eve'];
    db.user.findMany.mockResolvedValue(users(['ann', 'bob', 'cat', 'dan', 'eve', 'admin']));
    jest.mocked(holdsSystemRole).mockImplementation(async (id) => id === 'admin');
    await expect(syncActiveDirectory()).resolves.toEqual({ deactivated: 0 });
  });

  it('gives up on a directory that never answers instead of hanging', async () => {
    jest.useFakeTimers();
    jest.mocked(ldap.createClient).mockImplementation(() => {
      const c = fakeClient();
      c.bind = () => undefined; // no answer, ever
      return c;
    });
    const pending = authenticate('jdoe', 'right');
    await jest.advanceTimersByTimeAsync(31_000);
    await expect(pending).resolves.toBe(false);
    jest.useRealTimers();
  });
});
