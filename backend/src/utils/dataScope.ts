/**
 * Whose records a requester may reach in a module — the one place this is decided.
 *
 * The rule (docs/PERMISSIONS_V2.md, "Scope"):
 *   - the module's `view_all`            → the whole organisation;
 *   - its team action (`view` or `view_others`, per module) → the requester's DIRECT reports;
 *   - neither                            → nobody else.
 * The requester's OWN records are never part of this: they are always available to them
 * and every caller handles them before consulting the scope.
 *
 * Users is the one module scoped by department instead — see usersScope().
 *
 * No role names anywhere (CLAUDE.md → Authorization): a custom role scopes correctly the
 * moment its toggles are set.
 */
import type { PermissionMatrix } from '@izlearn/shared';
import { prisma } from '../config/prisma';
import { AppError } from './response';
import { hasPermission } from './permissions';
import { directReportIds } from './accessScope';

export type Scope = { all: true } | { all: false; userIds: string[] };

export interface ScopeRequester {
  id: string;
  permissions?: PermissionMatrix | Record<string, Record<string, boolean>>;
}

/** Org-wide via `view_all`, direct reports via `teamAction`, otherwise nobody. */
export async function teamScope(
  requester: ScopeRequester,
  module: string,
  teamAction: 'view' | 'view_others' = 'view',
): Promise<Scope> {
  const perms = requester.permissions as PermissionMatrix | undefined;
  if (hasPermission(perms, module, 'view_all')) return { all: true };
  if (hasPermission(perms, module, teamAction)) return { all: false, userIds: await directReportIds(requester.id) };
  return { all: false, userIds: [] };
}

export function inScope(scope: Scope, userId: string): boolean {
  return scope.all || scope.userIds.includes(userId);
}

/** A Prisma `where` fragment restricting a userId column to the scope (undefined = no limit). */
export function scopeUserFilter(scope: Scope): { in: string[] } | undefined {
  return scope.all ? undefined : { in: scope.userIds };
}

/** Throw 403 unless `targetUserId` is within the requester's scope for the module. */
export async function assertInTeamScope(
  requester: ScopeRequester,
  module: string,
  targetUserId: string,
  teamAction: 'view' | 'view_others' = 'view',
  message = 'This employee is outside your access scope.',
): Promise<void> {
  if (!inScope(await teamScope(requester, module, teamAction), targetUserId)) throw AppError.forbidden(message);
}

/**
 * Users module scope: `view_all` → everyone; `view` → the requester's own department;
 * otherwise nobody. Returns the department id to filter on, or null for no limit.
 */
export type UsersScope = { all: true } | { all: false; departmentId: string | null };

export function usersScope(requester: ScopeRequester & { departmentId?: string | null }): UsersScope {
  const perms = requester.permissions as PermissionMatrix | undefined;
  if (hasPermission(perms, 'userManagement', 'view_all')) return { all: true };
  return { all: false, departmentId: hasPermission(perms, 'userManagement', 'view') ? requester.departmentId ?? null : null };
}

/** Throw 403 unless the target user is within the requester's Users scope. */
export async function assertInUsersScope(
  requester: ScopeRequester & { departmentId?: string | null },
  targetUserId: string,
): Promise<void> {
  const scope = usersScope(requester);
  if (scope.all) return;
  if (scope.departmentId) {
    const u = await prisma.user.findFirst({ where: { id: targetUserId, isDeleted: false }, select: { departmentId: true } });
    if (u && u.departmentId === scope.departmentId) return;
  }
  throw AppError.forbidden('This user is outside your Users scope (your own department).');
}
