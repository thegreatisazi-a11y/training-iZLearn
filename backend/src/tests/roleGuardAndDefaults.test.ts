import { factoryMatrix } from '@izlearn/shared';
import { prisma } from '../config/prisma';
import { updateRole, saveRoleDefault, restoreRoleDefault, createRole } from '../services/role.service';
import { holdsSystemRole } from '../utils/accessScope';
import { signFromRequest } from '../services/eSignature.service';

jest.mock('../config/prisma', () => ({ prisma: { role: { findFirst: jest.fn(), findMany: jest.fn(async () => []), update: jest.fn(), create: jest.fn() } } }));
jest.mock('../services/eSignature.service', () => ({ signFromRequest: jest.fn().mockResolvedValue('signature') }));
jest.mock('../utils/accessScope', () => ({ holdsSystemRole: jest.fn(async () => false) }));

const db = prisma as any;
const req = (permissions: Record<string, Record<string, boolean>>) => ({ user: { id: 'editor', permissions } }) as any;
const roleEditor = { roleManagement: { view: true, edit: true, create: true } };

beforeEach(() => {
  jest.clearAllMocks();
  db.role.update.mockImplementation(async ({ data }: any) => ({ id: 'r', ...data }));
  db.role.create.mockImplementation(async ({ data }: any) => ({ id: 'new', ...data }));
});

describe('role permission guard', () => {
  it('refuses to newly grant a toggle the editor does not hold', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: { reports: { view: true } } });
    await expect(updateRole('r', { permissions: { reports: { view: true, view_all: true } }, reasonForChange: 'x' } as any, req(roleEditor)))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(db.role.update).not.toHaveBeenCalled();
  });

  it('lets someone working in the built-in administrator role grant any toggle, even one not yet in their own matrix', async () => {
    jest.mocked(holdsSystemRole).mockResolvedValueOnce(true);
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: true, permissions: { userManagement: { view: true, view_all: true } } });
    const admin = { user: { id: 'admin', activeRoleIsSystem: true, permissions: roleEditor } } as any;
    await updateRole('r', { permissions: { userManagement: { view: true, view_all: true, view_department: true } }, reasonForChange: 'Grant new toggle' } as any, admin);
    expect(db.role.update.mock.calls[0][0].data.permissions.userManagement.view_department).toBe(true);
  });

  it('a holder of the administrator role working in ANOTHER role cannot grant what that role lacks', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: { reports: { view: true } } });
    const switched = { user: { id: 'admin', activeRoleIsSystem: false, permissions: roleEditor } } as any;
    await expect(updateRole('r', { permissions: { reports: { view: true, view_all: true } }, reasonForChange: 'x' } as any, switched))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  it('lets an editor keep toggles the role already had, even ones the editor lacks', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: { reports: { view: true, view_all: true } } });
    await updateRole('r', { permissions: { reports: { view: true, view_all: true }, roleManagement: { view: true } }, reasonForChange: 'x' } as any, req(roleEditor));
    expect(db.role.update).toHaveBeenCalled();
  });

  it('rejects a matrix with an unmet dependency', async () => {
    await expect(createRole({ roleName: 'X', permissions: { jobDescription: { assign: true } } } as any, req({ jobDescription: { assign: true } })))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects unknown permission keys', async () => {
    await expect(createRole({ roleName: 'X', permissions: { courseManagement: { revise: true } } } as any, req({ courseManagement: { revise: true } })))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('only a holder of the built-in administrator role can change it', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'sys', isSystem: true, roleName: 'Admin', permissions: { reports: { view: true } } });
    await expect(updateRole('sys', { permissions: { reports: { view: false } }, reasonForChange: 'x' } as any, req(roleEditor)))
      .rejects.toMatchObject({ statusCode: 403 });
    jest.mocked(holdsSystemRole).mockResolvedValueOnce(true);
    await updateRole('sys', { permissions: { reports: { view: false } }, reasonForChange: 'x' } as any, req(roleEditor));
    expect(db.role.update).toHaveBeenCalled();
  });

  it('stores the matrix canonically: every catalog key explicit, a derived approve never overrides a real one', async () => {
    const role = await createRole({ roleName: 'X', permissions: { cv: { view: true, review: true } } } as any, req({ cv: { view: true, review: true } }));
    const p = (role as any).permissions;
    expect(p.courseManagement.view).toBe(false);
    expect(p.cv).toMatchObject({ view: true, review: true });
  });
});

describe('Save as Default / Restore Default', () => {
  it('saves the STORED matrix as the default, e-signed', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: { reports: { view: true } } });
    await saveRoleDefault('r', req(roleEditor));
    expect(signFromRequest).toHaveBeenCalled();
    const data = db.role.update.mock.calls[0][0].data;
    expect(data.defaultPermissions.reports.view).toBe(true);
    expect(data.defaultSavedBy).toBe('editor');
  });

  it('restores the saved default first', async () => {
    db.role.findFirst.mockResolvedValue({
      id: 'r', isSystem: false, factoryKey: 'trainee',
      permissions: { reports: { view: true } },
      defaultPermissions: { reports: { view: false } },
    });
    const r = await restoreRoleDefault('r', req(roleEditor));
    expect(r.restoredFrom).toBe('saved');
    expect(db.role.update.mock.calls[0][0].data.permissions.reports.view).toBe(false);
  });

  it('falls back to the factory default for a built-in role (found by factoryKey, not name)', async () => {
    const trainee = factoryMatrix('trainee')!;
    const editor = { ...roleEditor } as Record<string, Record<string, boolean>>;
    for (const [m, flags] of Object.entries(trainee)) editor[m] = { ...(editor[m] ?? {}), ...flags };
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, roleName: 'Learners', factoryKey: 'trainee', permissions: {}, defaultPermissions: null });
    const r = await restoreRoleDefault('r', req(editor));
    expect(r.restoredFrom).toBe('factory');
    expect(db.role.update.mock.calls[0][0].data.permissions.courseManagement.view).toBe(true);
  });

  it('restores a snapshot holding a retired key instead of refusing it as unknown', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: {}, defaultPermissions: { reports: { view: true }, jobDescription: { edit: true } } });
    const editor = { ...roleEditor, reports: { view: true } };
    const r = await restoreRoleDefault('r', req(editor));
    expect(r.restoredFrom).toBe('saved');
    const saved = db.role.update.mock.calls[0][0].data.permissions;
    expect(saved.reports.view).toBe(true);
    expect(saved.jobDescription).not.toHaveProperty('edit');
  });

  it('409 when a custom role has no default', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, factoryKey: null, permissions: {}, defaultPermissions: null });
    await expect(restoreRoleDefault('r', req(roleEditor))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('restore cannot be used to escalate', async () => {
    db.role.findFirst.mockResolvedValue({ id: 'r', isSystem: false, permissions: {}, defaultPermissions: { backup: { view: true, approve: true } } });
    await expect(restoreRoleDefault('r', req(roleEditor))).rejects.toMatchObject({ statusCode: 403 });
  });
});
