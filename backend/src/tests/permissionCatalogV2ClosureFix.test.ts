import type { PrismaClient } from '@prisma/client';
import { unmetDependencies, PERMISSION_CATALOG, requiresOf } from '@izlearn/shared';
import { isScopeToggle, migrateMatrixToV2 } from '../../prisma/permissionCatalogV2';
import {
  closureGrantsFromAudit,
  correctRoleMatrix,
  deliberateGrantsAfter,
  migratePermissionCatalogV2ClosureFix,
  CLOSURE_FIX_MARKER,
} from '../../prisma/permissionCatalogV2ClosureFix';

// F2 (test report 12-Dec-2026): the first v2 migration satisfied requirements by GRANTING
// them, so the live Trainee (which held Print toggles) gained view_others on Certificates
// and Assessments plus Team JD / CV view.

const v2Row = (added: string[]) => ({
  userId: 'SYSTEM', reasonForChange: 'Permission catalog v2: every toggle is now checked exactly; hidden rules replaced by visible toggles',
  oldValue: {}, newValue: { added }, timestamp: new Date('2026-12-11T18:00:00Z'),
});

describe('migrateMatrixToV2 — requirements are never granted', () => {
  it('drops a Print the role cannot use instead of widening its view', () => {
    const { next, dropped } = migrateMatrixToV2({
      certificates: { view: true, print: true },
      assessments: { view: true, print: true },
      cv: { print: true },
    });
    expect(next.certificates).toMatchObject({ view: true, view_others: false, print: false });
    expect(next.assessments).toMatchObject({ view: true, view_others: false, print: false });
    expect(next.cv).toMatchObject({ view: false, print: false });
    expect(dropped).toEqual(expect.arrayContaining([expect.stringMatching(/^certificates:print/)]));
    expect(unmetDependencies(next)).toEqual([]);
  });
});

describe('closure fix — pure parts', () => {
  it('reads only the "required by" grants from the v2 audit row', () => {
    expect(closureGrantsFromAudit(v2Row([
      'team:reset_password (direct supervisors could reset passwords without a toggle)',
      'certificates:view_others (required by certificates:print)',
      'cv:view (required by cv:print)',
      'scheduling:view_team (required by scheduling:view_all)',
    ]) as any)).toEqual(['certificates:view_others', 'cv:view']);
    expect(closureGrantsFromAudit(undefined)).toEqual([]);
  });

  it('treats only a person switching a key ON as deliberate', () => {
    const keep = deliberateGrantsAfter([
      { userId: 'admin', reasonForChange: 'x', timestamp: new Date(), oldValue: { permissions: { cv: { view: false } } }, newValue: { permissions: { cv: { view: true }, certificates: { view_others: true } } } },
      { userId: 'SYSTEM', reasonForChange: 'x', timestamp: new Date(), oldValue: { permissions: {} }, newValue: { permissions: { jobDescription: { view: true } } } },
    ] as any);
    expect([...keep].sort()).toEqual(['certificates:view_others', 'cv:view']);
  });

  it('removes the live Trainee over-grants and the toggles that depended on them', () => {
    const trainee = {
      certificates: { view: true, view_others: true, print: true, create: true },
      assessments: { view: true, view_others: true, print: true },
      jobDescription: { view: true, print: true },
      cv: { view: true, print: true },
    };
    const { next, removed } = correctRoleMatrix(trainee,
      ['certificates:view_others', 'assessments:view_others', 'jobDescription:view', 'cv:view'], new Set());
    expect(next.certificates).toMatchObject({ view: true, view_others: false, print: false, create: false });
    expect(next.assessments).toMatchObject({ view: true, view_others: false, print: false });
    expect(next.jobDescription).toMatchObject({ view: false, print: false });
    expect(next.cv).toMatchObject({ view: false, print: false });
    expect(removed.length).toBeGreaterThanOrEqual(8);
    expect(unmetDependencies(next)).toEqual([]);
  });

  it('keeps a narrower scope a wider one implies (admins keep View All Schedules)', () => {
    const { next } = correctRoleMatrix({ scheduling: { view: true, view_team: true, view_all: true } }, [], new Set());
    expect(next.scheduling).toMatchObject({ view: true, view_team: true, view_all: true });
    const implied = correctRoleMatrix({ scheduling: { view: true, view_all: true } }, [], new Set()).next;
    expect(implied.scheduling).toMatchObject({ view_team: true, view_all: true });
  });

  it('every scope toggle requires only narrower scope toggles (the rule above depends on it)', () => {
    for (const def of PERMISSION_CATALOG) {
      for (const a of def.actions) {
        if (!isScopeToggle(a.key)) continue;
        for (const ref of requiresOf(def.module, a.key)) expect(`${def.module}:${a.key} -> ${ref}`).toMatch(/-> \w+:view\w*$/);
      }
    }
  });

  it('keeps a key an administrator switched on after the migration', () => {
    const { next } = correctRoleMatrix({ cv: { view: true, print: true } }, ['cv:view'], new Set(['cv:view']));
    expect(next.cv).toMatchObject({ view: true, print: true });
  });

  it('applies Generate Certificate\'s new requirement to every role', () => {
    const { next, removed } = correctRoleMatrix({ certificates: { view: true, create: true } }, [], new Set());
    expect(next.certificates.create).toBe(false);
    expect(removed).toEqual([expect.stringMatching(/^certificates:create \(needs certificates:view_others\)/)]);
  });
});

describe('migratePermissionCatalogV2ClosureFix', () => {
  let roles: any[]; let audit: any[]; let marker: unknown; let tx: any; let client: PrismaClient;
  beforeEach(() => {
    marker = null;
    roles = [
      { id: 'trainee', roleName: 'Trainee', permissions: { certificates: { view: true, view_others: true, print: true } } },
      { id: 'admin', roleName: 'Super Admin', permissions: { certificates: { view: true, view_others: true, view_all: true, print: true, create: true } } },
    ];
    audit = [{ entityId: 'trainee', ...v2Row(['certificates:view_others (required by certificates:print)']) }];
    tx = {
      systemConfig: { findUnique: jest.fn(async () => marker), create: jest.fn(async () => { marker = 'done'; }) },
      role: { findMany: jest.fn(async () => roles), update: jest.fn(async ({ where, data }) => Object.assign(roles.find((r) => r.id === where.id), data)) },
      auditTrail: { findMany: jest.fn(async ({ where }) => audit.filter((a) => a.entityId === where.entityId)), create: jest.fn() },
    };
    client = { $transaction: jest.fn(async (work) => work(tx)) } as unknown as PrismaClient;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('corrects only the affected role, audits it as SYSTEM and writes its marker once', async () => {
    await migratePermissionCatalogV2ClosureFix(client);
    expect(roles[0].permissions.certificates).toMatchObject({ view: true, view_others: false, print: false });
    expect(roles[1].permissions.certificates).toMatchObject({ view_others: true, view_all: true, print: true, create: true });
    expect(tx.role.update).toHaveBeenCalledTimes(1);
    expect(tx.auditTrail.create.mock.calls[0][0].data).toMatchObject({ userId: 'SYSTEM', action: 'PERMISSION_CHANGE', entityId: 'trainee' });
    expect(tx.systemConfig.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: CLOSURE_FIX_MARKER }) }));

    roles[0].permissions.certificates.view_others = true; // a later deliberate edit
    await migratePermissionCatalogV2ClosureFix(client);
    expect(roles[0].permissions.certificates.view_others).toBe(true);
    expect(tx.role.update).toHaveBeenCalledTimes(1);
  });
});
