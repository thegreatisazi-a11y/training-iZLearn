import { Request } from 'express';
import type { ExportTable } from '../utils/exportTable';
import { PERMISSION_CATALOG, PERMISSION_CATEGORIES } from '@izlearn/shared';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { listOrderBy } from '../utils/listSort';
import { AppError } from '../utils/response';
import { auditContext } from '../utils/auditContext';
import { signFromRequest } from './eSignature.service';
import { PARKED_PERMISSION_MODULES, canonicalRoleMatrix, factoryMatrix, permissionLabel, unmetDependencies } from '@izlearn/shared';
import { hasPermission } from '../utils/permissions';
import { holdsSystemRole } from '../utils/accessScope';
import type { CreateRoleInput, UpdateRoleInput, PaginationQuery, PermissionMatrix } from '@izlearn/shared';
import { normalizeRoleName } from '../utils/roleIdentity';

async function assertUniqueRoleName(name: string, exceptId?: string): Promise<void> {
  const key = normalizeRoleName(name);
  const roles = await prisma.role.findMany({ where: { isDeleted: false }, select: { id: true, roleName: true, isSystem: true } });
  if (key === normalizeRoleName('Super Admin') && roles.some((role) => role.isSystem && role.id !== exceptId)) {
    throw AppError.conflict('The Super Admin name is reserved for the protected system role, even after it is renamed.');
  }
  if (roles.some((role) => role.id !== exceptId && normalizeRoleName(role.roleName) === key)) {
    throw AppError.conflict('A role with this name already exists. Spaces, underscores and case are treated as equivalent.');
  }
}

/**
 * Store the matrix canonically over the catalog: every catalog action explicit, the
 * derived legacy flags alongside (no route reads them since catalog v2; they are kept so
 * an older build reading this data still sees a coherent matrix), unknown keys dropped.
 */
function normalizePermissions(permissions: PermissionMatrix | null | undefined): Prisma.InputJsonValue {
  return canonicalRoleMatrix(permissions as Record<string, Record<string, boolean>>) as Prisma.InputJsonValue;
}

const LEGACY_FLAG_KEYS = new Set(['read', 'write', 'approve', 'print', 'export']);
const CATALOG_KEYS = new Map(PERMISSION_CATALOG.map((m) => [m.module, new Set(m.actions.map((a) => a.key))]));

/**
 * Guard every permission matrix written through Roles & Access Control.
 *
 *  1. Unknown keys are refused — a typo'd or retired key would otherwise be silently
 *     dropped, and the admin would believe they had granted something.
 *  2. Dependencies (catalog `requires`) must be met — e.g. "Assign JD" without "View Team
 *     JDs" would be a toggle that can never be used.
 *  3. No escalation: an editor may newly GRANT only toggles they hold themselves. Toggles
 *     the role already had are untouched, so an editor can still adjust a role that holds
 *     more than they do, but cannot use it to gain anything.
 */
function assertMatrixAcceptable(
  submitted: PermissionMatrix,
  previous: PermissionMatrix | null,
  actor: { permissions?: PermissionMatrix; activeRoleIsSystem?: boolean },
): void {
  const actorPermissions = actor.permissions;
  const unknown: string[] = [];
  for (const [mod, flags] of Object.entries(submitted ?? {})) {
    if (PARKED_PERMISSION_MODULES.includes(mod)) continue; // kept verbatim, not edited here
    const known = CATALOG_KEYS.get(mod);
    for (const [action, on] of Object.entries((flags ?? {}) as Record<string, boolean>)) {
      if (on !== true || LEGACY_FLAG_KEYS.has(action)) continue;
      if (!known || !known.has(action)) unknown.push(`${mod}:${action}`);
    }
  }
  if (unknown.length) {
    throw AppError.badRequest(`Unknown permission${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}.`);
  }

  const next = canonicalRoleMatrix(submitted as Record<string, Record<string, boolean>>);
  const unmet = unmetDependencies(next);
  if (unmet.length) {
    const lines = unmet.map((u) => `${permissionLabel(u.action)} requires ${u.missing.map(permissionLabel).join(', ')}`);
    throw AppError.badRequest(`Some permissions are missing what they depend on: ${lines.join('; ')}.`);
  }

  const prev = previous ? canonicalRoleMatrix(previous as Record<string, Record<string, boolean>>) : null;
  const escalations: string[] = [];
  for (const def of PERMISSION_CATALOG) {
    for (const a of def.actions) {
      if (next[def.module][a.key] !== true) continue;
      if (prev && prev[def.module][a.key] === true) continue;
      if (!hasPermission(actorPermissions, def.module, a.key)) escalations.push(`${def.module}:${a.key}`);
    }
  }
  // Someone working in the built-in administrator role may grant anything: that role holds
  // every permission by definition, and a toggle added in a release (before it reaches the
  // administrator's own matrix) must not lock the administrator out of granting it.
  if (escalations.length && !actor.activeRoleIsSystem) {
    throw AppError.forbidden(
      `You can only grant permissions you hold yourself. Not held: ${escalations.map(permissionLabel).join(', ')}.`,
    );
  }
}

/** The built-in administrator role can be changed only by someone currently holding it. */
async function assertMayEditSystemRole(role: { isSystem: boolean }, req: Request): Promise<void> {
  if (role.isSystem && !(await holdsSystemRole(req.user!.id))) {
    throw AppError.forbidden('Only a holder of the built-in administrator role can change that role.');
  }
}

/** Order-independent JSON comparison so a reordered-but-identical matrix is a no-op. */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/**
 * Role management (Module 3) — RBAC roles + permission matrix. Soft-delete only;
 * seeded/system roles can never be hard-deleted, only deactivated. Plain writes
 * are captured by the Prisma audit middleware; permission changes are flagged as
 * PERMISSION_CHANGE.
 */
export async function listRoles(q: PaginationQuery) {
  const where: Prisma.RoleWhereInput = {
    isDeleted: false,
    ...(q.includeInactive ? {} : { isActive: true }),
    // CR-4: search matches the role name OR its description.
    ...(q.search
      ? {
          OR: [
            { roleName: { contains: q.search, mode: 'insensitive' } },
            { description: { contains: q.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [data, total] = await Promise.all([
    prisma.role.findMany({
      where,
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      orderBy: listOrderBy(q, ['roleName', 'description', 'isActive'], 'roleName', 'asc'),
    }),
    prisma.role.count({ where }),
  ]);
  return { data, total, page: q.page, pageSize: q.pageSize };
}

/** Column/row data for the roles list. */
export async function buildRolesExport(q: PaginationQuery): Promise<ExportTable> {
  const { data } = await listRoles({ ...q, page: 1, pageSize: 100000 });
  const columns = [
    { header: 'Role', key: 'role' },
    { header: 'Description', key: 'description' },
    { header: 'Status', key: 'status' },
  ];
  const rows = data.map((r) => ({
    role: r.roleName,
    description: r.description ?? '',
    status: r.isActive ? 'Active' : 'Inactive',
  }));
  return { title: 'Roles & Access Control', columns, rows };
}

/**
 * Column/row data for ONE role's permission matrix.
 *
 * Lists EVERY catalog action, granted or not — a matrix showing only what is granted cannot
 * be reviewed, because "absent" and "denied" look identical. Built from PERMISSION_CATALOG
 * server-side so it can no longer drift from the print/PDF version.
 */
export async function buildRolePermissionsExport(id: string): Promise<ExportTable> {
  const role = await getRole(id);
  const matrix = (role.permissions ?? {}) as PermissionMatrix;
  const categoryLabel: Record<string, string> = Object.fromEntries(
    PERMISSION_CATEGORIES.map((c) => [c.key, c.label]),
  );
  const columns = [
    { header: 'Category', key: 'category' },
    { header: 'Module', key: 'module' },
    { header: 'Module Key', key: 'moduleKey' },
    { header: 'Action', key: 'action' },
    { header: 'Action Key', key: 'actionKey' },
    { header: 'Granted', key: 'granted' },
  ];
  const rows: Array<Record<string, unknown>> = [];
  for (const def of PERMISSION_CATALOG) {
    for (const a of def.actions) {
      rows.push({
        category: categoryLabel[def.category] ?? def.category,
        module: def.label,
        moduleKey: def.module,
        action: a.label,
        actionKey: a.key,
        granted: matrix[def.module]?.[a.key] ? 'Yes' : 'No',
      });
    }
  }
  return { title: `Role Permissions - ${role.roleName}`, columns, rows };
}

export async function getRole(id: string) {
  const role = await prisma.role.findFirst({ where: { id, isDeleted: false } });
  if (!role) throw AppError.notFound('Role not found');
  return role;
}

export async function createRole(input: CreateRoleInput, req: Request) {
  await assertUniqueRoleName(input.roleName);
  assertMatrixAcceptable(input.permissions, null, req.user!);
  // CR-6: creating a role is a controlled action — two-component e-signature.
  await signFromRequest(req, 'Role', 'new', 'Approved');
  return prisma.role.create({
    data: {
      roleName: input.roleName,
      description: input.description ?? null,
      permissions: normalizePermissions(input.permissions),
      createdBy: req.user!.id,
    },
  });
}

export async function updateRole(id: string, input: UpdateRoleInput, req: Request) {
  const existing = await getRole(id);
  if (existing.isSystem && input.isActive === false) {
    throw AppError.badRequest('The built-in administrator role cannot be deactivated.');
  }
  if (input.roleName !== undefined) await assertUniqueRoleName(input.roleName, id);

  // No-op rule: if nothing actually changes, do NOT sign, write, or audit.
  // The editor shows catalog modules only, so a parked module's stored flags are carried
  // over from the existing role rather than wiped by the save.
  if (input.permissions !== undefined) {
    const stored = (existing.permissions ?? {}) as Record<string, Record<string, boolean>>;
    const withParked = { ...input.permissions } as Record<string, Record<string, boolean>>;
    for (const mod of PARKED_PERMISSION_MODULES) if (!withParked[mod] && stored[mod]) withParked[mod] = stored[mod];
    input = { ...input, permissions: withParked as PermissionMatrix };
  }
  const normalizedNew = input.permissions !== undefined ? normalizePermissions(input.permissions) : undefined;
  // Compare canonical to canonical, so a stored matrix still in an older shape is not
  // mistaken for a change.
  const permsChanged =
    normalizedNew !== undefined &&
    stableStringify(normalizedNew) !== stableStringify(normalizePermissions(existing.permissions as PermissionMatrix));
  // E1: role name is now editable from the Edit dialog (controlled, e-signed).
  const nameChanged = input.roleName !== undefined && input.roleName.trim() !== existing.roleName;
  const descChanged = input.description !== undefined && (input.description ?? null) !== (existing.description ?? null);
  const activeChanged = input.isActive !== undefined && input.isActive !== existing.isActive;
  if (!permsChanged && !nameChanged && !descChanged && !activeChanged) {
    return existing;
  }

  await assertMayEditSystemRole(existing, req);
  if (permsChanged) {
    assertMatrixAcceptable(input.permissions!, existing.permissions as PermissionMatrix, req.user!);
  }

  // CR-6: role/permission edits require an electronic signature (username +
  // signature password + confirm + reason), captured here before the write.
  await signFromRequest(req, 'Role', id, 'Approved');
  if (permsChanged) {
    auditContext.setActionOverride('PERMISSION_CHANGE');
  }
  return prisma.role.update({
    where: { id },
    data: {
      ...(nameChanged ? { roleName: input.roleName!.trim() } : {}),
      ...(descChanged ? { description: input.description } : {}),
      ...(permsChanged ? { permissions: normalizedNew } : {}),
      ...(activeChanged ? { isActive: input.isActive } : {}),
    },
  });
}

/**
 * "Save as Default" — record the role's CURRENT saved matrix as the default that Restore
 * Default returns to. Unsaved edits in the dialog are not involved: the stored matrix is
 * what is captured, so the default is always one that was itself e-signed when saved.
 * E-signed; the before/after default lands in the audit trail.
 */
export async function saveRoleDefault(id: string, req: Request) {
  const role = await getRole(id);
  await assertMayEditSystemRole(role, req);
  const current = normalizePermissions(role.permissions as PermissionMatrix);
  await signFromRequest(req, 'Role', id, 'Approved');
  return prisma.role.update({
    where: { id },
    data: { defaultPermissions: current, defaultSavedAt: new Date(), defaultSavedBy: req.user!.id },
  });
}

/**
 * The matrix Restore Default would apply: the role's saved default, else — for one of the
 * four built-in roles — its factory matrix. Null when the role has neither.
 */
export function restorableDefault(role: { defaultPermissions: unknown; factoryKey: string | null }):
  { source: 'saved' | 'factory'; matrix: PermissionMatrix } | null {
  // A snapshot may predate a release that retired keys: those grant nothing, so drop them
  // (canonical form) rather than refuse the restore as "Unknown permission". Rights that
  // MOVED to a new key are converted by that release's migration (e.g. migrateSavedDefaults).
  if (role.defaultPermissions) {
    return { source: 'saved', matrix: canonicalRoleMatrix(role.defaultPermissions as Record<string, Record<string, boolean>>) as unknown as PermissionMatrix };
  }
  const f = factoryMatrix(role.factoryKey);
  return f ? { source: 'factory', matrix: f as PermissionMatrix } : null;
}

/**
 * "Restore Default" — replace the role's permissions with its saved default (or factory
 * default). Subject to the same guards as an edit: no escalation, dependencies met,
 * built-in administrator role only by a holder. E-signed; audited as PERMISSION_CHANGE.
 */
export async function restoreRoleDefault(id: string, req: Request) {
  const role = await getRole(id);
  const def = restorableDefault(role);
  if (!def) throw AppError.conflict('This role has no saved default and no factory default to restore.');
  await assertMayEditSystemRole(role, req);
  const next = normalizePermissions(def.matrix);
  if (stableStringify(next) === stableStringify(normalizePermissions(role.permissions as PermissionMatrix))) {
    return { ...role, restoredFrom: def.source, unchanged: true };
  }
  assertMatrixAcceptable(def.matrix, role.permissions as PermissionMatrix, req.user!);
  await signFromRequest(req, 'Role', id, 'Approved');
  auditContext.setActionOverride('PERMISSION_CHANGE');
  const updated = await prisma.role.update({ where: { id }, data: { permissions: next } });
  return { ...updated, restoredFrom: def.source, unchanged: false };
}

/** Soft-delete (deactivate) — the only kind of delete for roles. CR-6: e-signed. */
export async function deactivateRole(id: string, req: Request) {
  const role = await getRole(id);
  // The built-in administrator role is permanent. Without it there would be no role the
  // privilege-escalation guards could anchor on, and an organisation that rebuilt its
  // roles from scratch could lock itself out of its own administration. It may still be
  // renamed and its permissions edited — only removal is refused.
  if (role.isSystem) {
    throw AppError.badRequest(
      'The built-in administrator role cannot be deleted or deactivated. You may rename it or edit its permissions instead.',
    );
  }
  await signFromRequest(req, 'Role', id, 'Approved');
  return prisma.role.update({ where: { id }, data: { isActive: false, isDeleted: true } });
}
