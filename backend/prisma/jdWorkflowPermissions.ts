import type { PrismaClient, Prisma } from '@prisma/client';
import { deriveLegacyFlags } from '@izlearn/shared';

/**
 * The access check AS IT WAS when this migration was written: an exact key, or the
 * legacy flag it derived from (view ← read; create/edit/assign ← write). hasPermission()
 * no longer falls back (permission catalog v2), but this historical step must keep
 * producing the result it always did — it is frozen, not re-interpreted.
 */
const LEGACY_SOURCE: Record<string, string> = { view: 'read', create: 'write', edit: 'write', assign: 'write', print: 'print', export: 'export' };
function heldAtTheTime(perms: Record<string, Record<string, boolean>>, action: string): boolean {
  const jd = perms.jobDescription ?? {};
  return jd[action] === true || jd[LEGACY_SOURCE[action]] === true;
}
import { normalizeRoleName } from '../src/utils/roleIdentity';

/** Preserve existing management rights while retiring the old approval/own-response switches. */
export async function migrateJdWorkflowPermissions(prisma: PrismaClient): Promise<void> {
  const marker = 'migration.jd_assignment_workflow_permissions_v1';
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: marker } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });
    for (const role of roles) {
      const permissions = (role.permissions ?? {}) as unknown as Record<string, Record<string, boolean>>;
      if (!permissions.jobDescription) continue;
      const before = permissions.jobDescription;
      const flags: Record<string, boolean> = {};
      for (const action of ['view', 'create', 'edit', 'assign', 'print', 'export'] as const) {
        flags[action] = heldAtTheTime(permissions, action);
      }
      // Personal My JD remains available without management-module access.
      if (!role.isSystem && normalizeRoleName(role.roleName) === normalizeRoleName('Trainee') && !flags.create && !flags.edit && !flags.assign) flags.view = false;
      const after = { ...flags, ...deriveLegacyFlags(flags) };
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      const next = { ...permissions, jobDescription: after };
      await tx.role.update({ where: { id: role.id }, data: { permissions: next as Prisma.InputJsonValue } });
      await tx.auditTrail.create({ data: {
        userId: 'SYSTEM', userFullName: 'System', action: 'PERMISSION_CHANGE', entityType: 'Role', entityId: role.id,
        oldValue: { permissions: { jobDescription: before } }, newValue: { permissions: { jobDescription: after } },
        reasonForChange: 'Align JD permissions with template editing, assignment and personal acknowledgement workflows',
      } });
    }
    await tx.systemConfig.create({ data: { key: marker, value: 'done', updatedBy: 'SYSTEM', description: 'Retired separate JD approval/own-response switches; preserved existing template and assignment rights' } });
  });
}
