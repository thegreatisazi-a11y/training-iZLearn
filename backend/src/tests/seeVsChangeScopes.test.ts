import type { PrismaClient } from '@prisma/client';
import type { Request } from 'express';
import { FACTORY_ROLE_DEFINITIONS, factoryMatrix, unmetDependencies } from '@izlearn/shared';
import {
  CHANGE_SCOPES_MARKER, JD_TEMPLATES_MARKER, SAVED_DEFAULTS_MARKER, SPLIT_NEW_KEYS, SYSTEM_ROLE_NEW_KEYS_MARKER,
  convertSavedDefault, migrateChangeScopes, migrateJdTemplatesModule, migrateSavedDefaults, migrateSystemRoleNewKeys,
  splitChangeScopes, templateFlagsFrom,
} from '../../prisma/jdPermissionSplit';
import { reviewCV } from '../services/cv.service';
import { prisma } from '../config/prisma';

jest.mock('../config/prisma', () => ({ prisma: {
  user: { findFirst: jest.fn(async ({ where }: any) => ({ id: where.id })), findMany: jest.fn(async () => mockReports) },
  curriculumVitae: { findFirst: jest.fn(async () => ({ id: 'cv', status: 'SUBMITTED' })), update: jest.fn(async () => ({ id: 'cv', status: 'APPROVED' })) },
} }));
jest.mock('../services/eSignature.service', () => ({ signFromRequest: jest.fn(async () => 'signature') }));
jest.mock('../services/notification.service', () => ({ notifyCvSubmitted: jest.fn(async () => undefined), notifyCvReviewed: jest.fn(async () => undefined) }));
let mockReports: { id: string }[] = [];

/** A mocked transaction over in-memory roles, like the other migration tests. */
function fakeDb(roles: any[]) {
  const markers = new Set<string>();
  const tx = {
    systemConfig: {
      findUnique: jest.fn(async ({ where }: any) => (markers.has(where.key) ? { key: where.key } : null)),
      create: jest.fn(async ({ data }: any) => { markers.add(data.key); }),
    },
    role: {
      findMany: jest.fn(async ({ where }: any = {}) => roles.filter((r) => where?.isSystem === undefined || !!r.isSystem === where.isSystem)),
      update: jest.fn(async ({ where, data }: any) => Object.assign(roles.find((r) => r.id === where.id), data)),
    },
    auditTrail: { create: jest.fn() },
  };
  return { tx, markers, client: { $transaction: jest.fn(async (work: any) => work(tx)) } as unknown as PrismaClient };
}

describe('JD Templates module migration', () => {
  it('gives each role exactly the template rights it had through Job Descriptions', () => {
    expect(templateFlagsFrom({ view: true, create: true, edit: false, assign: true, print: true, export: false }))
      .toMatchObject({ view: true, create: true, edit: false, print: true, export: false });
    expect(templateFlagsFrom(undefined)).toMatchObject({ view: false, create: false, edit: false, print: false, export: false });
  });

  it('runs once, skips roles that already have the module, and audits each change', async () => {
    const roles = [
      { id: 'sup', permissions: { jobDescription: { view: true, assign: true, print: true } } },
      { id: 'seeded', permissions: { jdTemplates: { view: true } } },
    ];
    const { tx, client } = fakeDb(roles);
    await migrateJdTemplatesModule(client);
    expect(roles[0].permissions).toMatchObject({ jdTemplates: { view: true, create: false, print: true } });
    expect(roles[1].permissions).toEqual({ jdTemplates: { view: true } });
    expect(tx.auditTrail.create).toHaveBeenCalledTimes(1);
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: JD_TEMPLATES_MARKER }) }));
    await migrateJdTemplatesModule(client);
    expect(tx.role.update).toHaveBeenCalledTimes(1);
  });
});

describe('seeing versus changing: carrying existing roles over', () => {
  it('keeps org-wide reach for roles that had it through View All, with the new "All" toggles', () => {
    const { next, changes } = splitChangeScopes({
      jobDescription: { view: true, view_all: true, assign: true, create: true, edit: true },
      jdTemplates: { view: true, create: true, edit: true },
      cv: { view: true, view_all: true, review: true },
      userManagement: { view: true, view_all: true, edit: true, assign: true, approve: false, reset_password: true },
      team: { view: true }, // Assign JDs also needs My Team: View (the employee picker)
    });
    expect(next.jobDescription).toMatchObject({ view_all: true, assign: true, assign_all: true });
    expect(next.jobDescription).not.toHaveProperty('create');
    expect(next.jobDescription).not.toHaveProperty('edit');
    expect(next.cv).toMatchObject({ review: true, review_all: true });
    expect(next.userManagement).toMatchObject({ edit_all: true, assign_all: true, approve_all: false, reset_password_all: true });
    expect(unmetDependencies(next)).toEqual([]);
    expect(changes.join(' ')).toContain('jobDescription:assign_all');
  });

  it('gives nothing wider to a team-only role, and keeps a department-scoped Users role at its department', () => {
    const { next, changes } = splitChangeScopes({
      jobDescription: { view: true, assign: true },
      jdTemplates: { view: true },
      cv: { view: true, review: true },
      userManagement: { view: true, edit: true },
    });
    expect(next.jobDescription.assign_all).toBe(false);
    expect(next.cv.review_all).toBe(false);
    expect(next.userManagement.edit_all).toBe(false);
    expect(next.userManagement.view_department).toBe(true);
    expect(changes).toContain('granted userManagement:view_department (View Users used to show the own department; it now also includes direct reports in other departments)');
    expect(next.userManagement.edit_department).toBe(true);
    expect(changes).toContain('granted userManagement:edit_department (it used to reach the own department)');
  });

  it('grants View JD Templates to an assigning role that lacks it, rather than switching Assign off', () => {
    const { next } = splitChangeScopes({ jobDescription: { view: true, assign: true }, team: { view: true } });
    expect(next.jobDescription.assign).toBe(true);
    expect(next.jdTemplates.view).toBe(true);
  });

  it('leaves an administrator\'s explicit "off" alone and runs once', async () => {
    const roles = [{ id: 'r', permissions: { jobDescription: { view: true, view_all: true, assign: true, assign_all: false }, jdTemplates: { view: true } } }];
    const { tx, client } = fakeDb(roles);
    await migrateChangeScopes(client);
    expect((roles[0].permissions as any).jobDescription.assign_all).toBe(false);
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: CHANGE_SCOPES_MARKER }) }));
    await migrateChangeScopes(client);
    expect(tx.systemConfig.create).toHaveBeenCalledTimes(1);
  });

  it('built-in roles satisfy every requirement; Supervisor sees and changes team JDs and CVs only', () => {
    for (const def of FACTORY_ROLE_DEFINITIONS) expect(unmetDependencies(factoryMatrix(def.factoryKey)!)).toEqual([]);
    const sup = factoryMatrix('supervisor')!;
    expect(sup.jobDescription).toMatchObject({ view: true, assign: true, view_all: false, assign_all: false });
    expect(sup.jdTemplates).toMatchObject({ view: true, create: false, edit: false });
    expect(sup.cv).toMatchObject({ review: true, review_all: false });
    expect(sup.userManagement).toMatchObject({ view_all: true, edit: false, edit_all: false });
  });
});

describe('the built-in administrator role holds every new toggle', () => {
  it('switches on every toggle added by the split for the isSystem role only, once, audited', async () => {
    const roles = [
      { id: 'admin', isSystem: true, permissions: { userManagement: { view: true, view_all: true, edit: true, edit_all: true }, cv: { view: true } } },
      { id: 'custom', isSystem: false, permissions: { userManagement: { view: true } } },
    ];
    const { tx, client } = fakeDb(roles);
    await migrateSystemRoleNewKeys(client);
    const admin = roles[0].permissions as any;
    for (const [mod, keys] of Object.entries(SPLIT_NEW_KEYS)) for (const key of keys) expect(`${mod}:${key}:${admin[mod][key]}`).toBe(`${mod}:${key}:true`);
    expect(unmetDependencies(admin)).toEqual([]);
    expect(roles[1].permissions).toEqual({ userManagement: { view: true } });
    expect(tx.auditTrail.create).toHaveBeenCalledTimes(1);
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: SYSTEM_ROLE_NEW_KEYS_MARKER }) }));
    await migrateSystemRoleNewKeys(client);
    expect(tx.role.update).toHaveBeenCalledTimes(1);
  });

  it('the factory Super Admin already holds every toggle', () => {
    const sa = factoryMatrix(FACTORY_ROLE_DEFINITIONS.find((d) => d.grants === 'all')!.factoryKey)!;
    for (const [mod, keys] of Object.entries(SPLIT_NEW_KEYS)) for (const key of keys) expect(sa[mod][key]).toBe(true);
  });
});

describe('saved defaults are converted like the live permissions', () => {
  it('moves template rights, adds the reach-preserving toggles and drops retired keys', () => {
    const old = { jobDescription: { view: true, view_all: true, assign: true, create: true, edit: true }, team: { view: true }, userManagement: { view: true, edit: true } };
    const next = convertSavedDefault(old, false);
    expect(next.jdTemplates).toMatchObject({ view: true, create: true, edit: true });
    expect(next.jobDescription).toMatchObject({ assign_all: true });
    expect(next.jobDescription).not.toHaveProperty('create');
    expect(next.userManagement).toMatchObject({ view_department: true, edit_department: true });
    expect(unmetDependencies(next)).toEqual([]);
  });

  it('leaves a snapshot saved after the split untouched, and runs once', async () => {
    const after = { jdTemplates: { view: true }, jobDescription: { view: true, view_all: true, assign: true, assign_all: false } };
    expect(convertSavedDefault(after, true)).toBe(after);
    const roles = [
      { id: 'old', isSystem: false, permissions: {}, defaultPermissions: { jobDescription: { view: true, edit: true } } },
      { id: 'new', isSystem: false, permissions: {}, defaultPermissions: after },
      { id: 'none', isSystem: false, permissions: {}, defaultPermissions: null },
    ];
    const { tx, client } = fakeDb(roles);
    await migrateSavedDefaults(client);
    expect((roles[0].defaultPermissions as any).jdTemplates.edit).toBe(true);
    expect(roles[1].defaultPermissions).toBe(after);
    expect(tx.role.update).toHaveBeenCalledTimes(1);
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: SAVED_DEFAULTS_MARKER }) }));
    await migrateSavedDefaults(client);
    expect(tx.role.update).toHaveBeenCalledTimes(1);
  });
});

describe('Users visibility: team, department, organisation', () => {
  it('View Team Users sees direct reports; View Department Users adds the department; View All Users everyone', async () => {
    const { usersVisibility, assertInUsersScope } = await import('../utils/dataScope');
    mockReports = [{ id: 'report' }];
    jest.mocked(prisma.user.findFirst).mockImplementation((async ({ where }: any) => ({ id: where.id, departmentId: where.id === 'colleague' ? 'dept' : 'other' })) as never);
    const team = { id: 'sup', departmentId: 'dept', permissions: { userManagement: { view: true } } } as any;
    expect(await usersVisibility(team)).toEqual({ all: false, departmentId: null, reportIds: ['report'] });
    await expect(assertInUsersScope(team, 'report')).resolves.toBeUndefined();
    await expect(assertInUsersScope(team, 'colleague')).rejects.toMatchObject({ statusCode: 403 });
    const dept = { ...team, permissions: { userManagement: { view: true, view_department: true } } };
    await expect(assertInUsersScope(dept, 'colleague')).resolves.toBeUndefined();
    await expect(assertInUsersScope(dept, 'stranger')).rejects.toMatchObject({ statusCode: 403 });
    expect(await usersVisibility({ id: 'sup', permissions: { userManagement: { view: true, view_all: true } } } as any)).toEqual({ all: true });
  });

  it('each action reaches team, department or organisation by its own toggle', async () => {
    const { assertUserActionScope, userActionScopes, inUserActionScope } = await import('../utils/dataScope');
    mockReports = [{ id: 'report' }];
    jest.mocked(prisma.user.findFirst).mockImplementation((async ({ where }: any) => ({ id: where.id, departmentId: where.id === 'colleague' ? 'dept' : 'other' })) as never);
    const as = (um: Record<string, boolean>) => ({ id: 'sup', departmentId: 'dept', permissions: { userManagement: { view: true, ...um } } }) as any;
    const team = as({ edit: true });
    await expect(assertUserActionScope(team, 'edit', 'report')).resolves.toBeUndefined();
    await expect(assertUserActionScope(team, 'edit', 'colleague')).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('Edit Department Users') });
    const dept = as({ view_department: true, edit: true, edit_department: true, approve: true });
    await expect(assertUserActionScope(dept, 'edit', 'colleague')).resolves.toBeUndefined();
    await expect(assertUserActionScope(dept, 'edit', 'stranger')).rejects.toMatchObject({ statusCode: 403 });
    await expect(assertUserActionScope(dept, 'approve', 'colleague')).rejects.toMatchObject({ statusCode: 403 }); // department is per action
    const scopes = await userActionScopes(dept);
    expect(inUserActionScope(scopes.edit, { id: 'x', departmentId: 'dept' })).toBe(true);
    expect(inUserActionScope(scopes.approve, { id: 'x', departmentId: 'dept' })).toBe(false);
    await expect(assertUserActionScope(as({ view_all: true, edit: true, edit_all: true }), 'edit', 'stranger')).resolves.toBeUndefined();
  });
});

describe('Review CV reaches direct reports unless Review All CVs is on', () => {
  const reviewer = (reviewAll: boolean) => ({
    user: { id: 'sup', permissions: { cv: { view: true, view_all: true, review: true, review_all: reviewAll } } },
    body: {},
  }) as unknown as Request;
  beforeEach(() => { mockReports = []; jest.mocked(prisma.curriculumVitae.update).mockClear(); });

  it('refuses a CV outside the team with View All CVs alone', async () => {
    await expect(reviewCV('other', { decision: 'APPROVE' } as any, reviewer(false))).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('Review All CVs') });
    expect(prisma.curriculumVitae.update).not.toHaveBeenCalled();
  });

  it('allows a direct report, and anyone with Review All CVs', async () => {
    mockReports = [{ id: 'report' }];
    await expect(reviewCV('report', { decision: 'APPROVE' } as any, reviewer(false))).resolves.toBeDefined();
    await expect(reviewCV('other', { decision: 'APPROVE' } as any, reviewer(true))).resolves.toBeDefined();
  });
});
