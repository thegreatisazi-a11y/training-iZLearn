import type { PrismaClient } from '@prisma/client';
import { PERMISSION_CATALOG } from '@izlearn/shared';
import { migrateJdWorkflowPermissions } from '../../prisma/jdWorkflowPermissions';

let roles: any[]; let marker: unknown; let tx: any; let client: PrismaClient;
beforeEach(() => {
  marker = null;
  roles = [
    { id: 'template-editor', roleName: 'Template Editor', permissions: { jobDescription: { view: true, edit: true, assign: false, approve: true, acknowledge: true }, reports: { view: true } } },
    { id: 'assigner', roleName: 'Supervisor', permissions: { jobDescription: { view: true, edit: false, assign: true, print: true, approve: true } } },
    { id: 'trainee', roleName: 'Trainee', permissions: { jobDescription: { view: true, acknowledge: true, print: true } } },
    { id: 'legacy', roleName: 'Legacy manager', permissions: { jobDescription: { read: true, write: true } } },
  ];
  tx = {
    systemConfig: { findUnique: jest.fn(async () => marker), create: jest.fn(async () => { marker = 'done'; }) },
    role: { findMany: jest.fn(async () => roles), update: jest.fn(async ({ where, data }) => Object.assign(roles.find((r) => r.id === where.id), data)) },
    auditTrail: { create: jest.fn() },
  };
  client = { $transaction: jest.fn(async (work) => work(tx)) } as unknown as PrismaClient;
});

it('shows only enforceable management and document actions in the JD permission matrix', () => {
  const actions = PERMISSION_CATALOG.find((module) => module.module === 'jobDescription')!.actions;
  // view_all added in permission catalog v2; assign_all when seeing and changing were split
  // (13-Dec-2026), and the template actions moved to their own JD Templates module.
  expect(actions.map((action) => action.key)).toEqual(['view', 'view_all', 'assign', 'assign_all', 'print', 'export']);
  expect(PERMISSION_CATALOG.find((module) => module.module === 'jdTemplates')!.actions.map((a) => a.key)).toEqual(['view', 'create', 'edit', 'print', 'export']);
});

it('preserves explicit template/assignment grants and unrelated modules while retiring old switches', async () => {
  await migrateJdWorkflowPermissions(client);
  expect(roles[0].permissions.jobDescription).toMatchObject({ view: true, edit: true, assign: false, approve: false });
  expect(roles[0].permissions.jobDescription.acknowledge).toBeUndefined();
  expect(roles[0].permissions.reports).toEqual({ view: true });
  expect(roles[1].permissions.jobDescription).toMatchObject({ edit: false, assign: true, print: true });
  expect(tx.auditTrail.create).toHaveBeenCalled();
});

it('removes baseline Trainee management-module access without removing personal JD print rights', async () => {
  await migrateJdWorkflowPermissions(client);
  expect(roles[2].permissions.jobDescription).toMatchObject({ view: false, read: false, print: true, assign: false });
});

it('does not remove management access from a deliberately empowered Trainee role', async () => {
  roles[2].permissions.jobDescription.assign = true;
  await migrateJdWorkflowPermissions(client);
  expect(roles[2].permissions.jobDescription).toMatchObject({ view: true, assign: true });
});

it('preserves effective legacy write permissions instead of silently disabling older custom roles', async () => {
  await migrateJdWorkflowPermissions(client);
  expect(roles[3].permissions.jobDescription).toMatchObject({ view: true, create: true, edit: true, assign: true });
});

it('runs once so subsequent administrator permission edits remain intact', async () => {
  await migrateJdWorkflowPermissions(client);
  roles[1].permissions.jobDescription.assign = false;
  const calls = tx.role.update.mock.calls.length;
  await migrateJdWorkflowPermissions(client);
  expect(tx.role.update).toHaveBeenCalledTimes(calls);
  expect(roles[1].permissions.jobDescription.assign).toBe(false);
});
