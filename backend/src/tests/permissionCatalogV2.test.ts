import type { PrismaClient } from '@prisma/client';
import { unmetDependencies, factoryMatrix } from '@izlearn/shared';
import { heldBeforeV2, migrateMatrixToV2, migratePermissionCatalogV2, PERMISSION_CATALOG_V2_MARKER } from '../../prisma/permissionCatalogV2';

describe('migrateMatrixToV2 — keep real access, drop bug-only access', () => {
  it('reads the OLD rule: exact key, else legacy fallback only when the key is absent', () => {
    expect(heldBeforeV2({ cv: { read: true } }, 'cv', 'view')).toBe(true);
    expect(heldBeforeV2({ cv: { read: true, view: false } }, 'cv', 'view')).toBe(false);
    expect(heldBeforeV2({ cv: { write: true } }, 'cv', 'view_all')).toBe(false); // no fallback for new keys
  });

  it('expands a legacy-only custom role into explicit keys', () => {
    const { next } = migrateMatrixToV2({ materialManagement: { read: true, write: true } });
    expect(next.materialManagement).toMatchObject({ view: true, create: true, edit: true, archive: true });
  });

  it('replaces the hidden supervisor reset with Reset Team Password', () => {
    const { next } = migrateMatrixToV2({ team: { view: true } });
    expect(next.team.reset_password).toBe(true);
  });

  it('keeps "see all users" and org-wide reports as explicit view_all', () => {
    const { next } = migrateMatrixToV2({ userManagement: { view: true }, reports: { view: true } });
    expect(next.userManagement.view_all).toBe(true);
    expect(next.reports.view_all).toBe(true);
  });

  it('turns the inferred org-wide JD / attempts scope into explicit toggles', () => {
    const { next } = migrateMatrixToV2({
      userManagement: { view: true, edit: true },
      jobDescription: { view: true },
      assessments: { view: true, view_others: true },
    });
    expect(next.jobDescription.view_all).toBe(true);
    expect(next.assessments.view_all).toBe(true);
    const plain = migrateMatrixToV2({ userManagement: { view: true }, jobDescription: { view: true } }).next;
    expect(plain.jobDescription.view_all).toBe(false);
  });

  it('keeps org-wide unblock for roles that could unblock', () => {
    const { next } = migrateMatrixToV2({ assessments: { view: true, approve: true } });
    expect(next.assessments).toMatchObject({ approve: true, view_others: true, view_all: true });
  });

  it('CV: supervisors get Review; "own CV only" roles lose the now-meaningless View', () => {
    expect(migrateMatrixToV2({ cv: { view: true }, team: { view: true } }).next.cv).toMatchObject({ view: true, review: true });
    expect(migrateMatrixToV2({ cv: { view: true, edit: true } }).next.cv).toMatchObject({ view: false, review: false });
  });

  it('grants Clone to course creators and Record Completion to schedule creators', () => {
    const { next } = migrateMatrixToV2({ courseManagement: { view: true, create: true }, scheduling: { view: true, create: true } });
    expect(next.courseManagement.clone).toBe(true);
    expect(next.scheduling.complete).toBe(true);
  });

  it('does not carry Trainee self-unblock from a derived write flag', () => {
    // Old Trainee: assessments view + take, which derived write — but approve was explicit false.
    const { next } = migrateMatrixToV2({ assessments: { view: true, take: true, approve: false, write: true, read: true } });
    expect(next.assessments.approve).toBe(false);
    expect(next.assessments.take).toBeUndefined();
  });

  it('drops retired keys and satisfies every declared dependency', () => {
    const { next } = migrateMatrixToV2({
      courseManagement: { view: true, revise: true, assign: true },
      jobDescription: { assign: true },
      dashboard: { view: true },
    });
    expect(next.courseManagement.revise).toBeUndefined();
    expect(next.dashboard.view).toBeUndefined();
    expect(unmetDependencies(next)).toEqual([]);
  });

  it('leaves the v2 factory matrices unchanged (apart from legacy flags)', () => {
    for (const key of ['superAdmin', 'supervisor', 'trainer', 'trainee']) {
      const f = factoryMatrix(key)!;
      const { next } = migrateMatrixToV2(f);
      for (const mod of Object.keys(f)) {
        for (const [a, v] of Object.entries(f[mod])) {
          if (['read', 'write'].includes(a)) continue;
          expect(`${key} ${mod}:${a}=${next[mod][a]}`).toBe(`${key} ${mod}:${a}=${v}`);
        }
      }
    }
  });
});

describe('migratePermissionCatalogV2', () => {
  let roles: any[]; let marker: unknown; let tx: any; let client: PrismaClient;
  beforeEach(() => {
    marker = null;
    roles = [
      { id: 'sys', roleName: 'Renamed Admin', isSystem: true, factoryKey: null, permissions: { team: { view: true } } },
      { id: 'sup', roleName: 'Supervisor', isSystem: false, factoryKey: null, permissions: { team: { view: true } } },
      { id: 'custom', roleName: 'QA Lead', isSystem: false, factoryKey: null, permissions: { reports: { read: true } } },
    ];
    tx = {
      systemConfig: { findUnique: jest.fn(async () => marker), create: jest.fn(async () => { marker = 'done'; }) },
      role: { findMany: jest.fn(async () => roles), update: jest.fn(async ({ where, data }) => Object.assign(roles.find((r) => r.id === where.id), data)) },
      auditTrail: { create: jest.fn() },
    };
    client = { $transaction: jest.fn(async (work) => work(tx)) } as unknown as PrismaClient;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('stamps factory keys by flag / unique baseline name, never on custom roles', async () => {
    await migratePermissionCatalogV2(client);
    expect(roles.map((r) => r.factoryKey)).toEqual(['superAdmin', 'supervisor', null]);
  });

  it('audits each changed role as SYSTEM and writes its marker', async () => {
    await migratePermissionCatalogV2(client);
    expect(tx.auditTrail.create).toHaveBeenCalledTimes(3);
    expect(tx.auditTrail.create.mock.calls[0][0].data).toMatchObject({ userId: 'SYSTEM', action: 'PERMISSION_CHANGE', entityType: 'Role' });
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: PERMISSION_CATALOG_V2_MARKER }) }));
    expect(roles[2].permissions.reports).toMatchObject({ view: true, view_all: true });
  });

  it('runs once, so later deliberate edits survive', async () => {
    await migratePermissionCatalogV2(client);
    roles[1].permissions.team.reset_password = false;
    const calls = tx.role.update.mock.calls.length;
    await migratePermissionCatalogV2(client);
    expect(tx.role.update).toHaveBeenCalledTimes(calls);
    expect(roles[1].permissions.team.reset_password).toBe(false);
  });
});
