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
 * Users follows the same rule, with a middle level `view_department` — see usersVisibility().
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
 * Whom the requester can SEE in Users (13-Dec-2026): `view_all` → everyone;
 * `view_department` → their own department plus their direct reports; `view` → their
 * direct reports; otherwise nobody. Actions are scoped separately (userActionScopes).
 */
export type UsersVisibility = { all: true } | { all: false; departmentId: string | null; reportIds: string[] };

export async function usersVisibility(requester: ScopeRequester & { departmentId?: string | null }): Promise<UsersVisibility> {
  const scope = await teamScope(requester, 'userManagement', 'view');
  if (scope.all) return scope;
  const dept = hasPermission(requester.permissions as PermissionMatrix | undefined, 'userManagement', 'view_department');
  return { all: false, departmentId: dept ? requester.departmentId ?? null : null, reportIds: scope.userIds };
}

/**
 * Users ACTIONS are scoped separately from what the requester can see, at the same three
 * levels: each action reaches the requester's DIRECT REPORTS; `<action>_department` adds
 * their own department; `<action>_all` reaches everyone (docs/PERMISSIONS_V2.md). Callers
 * also check the Users view scope.
 */
export const USER_ACTIONS = ['edit', 'assign', 'approve', 'reset_password'] as const;
export type UserAction = (typeof USER_ACTIONS)[number];
const USER_ACTION_LABELS: Record<UserAction, [string, string, string]> = {
  edit: ['edit', 'Edit Department Users', 'Edit All Users'],
  assign: ['change the reporting manager or functional role of', 'Assign Manager / Role for Department Users', 'Assign Manager / Role for All Users'],
  approve: ['activate, deactivate or change the roles of', 'Activate / Deactivate / Change Roles for Department Users', 'Activate / Deactivate / Change Roles for All Users'],
  reset_password: ['reset the password of', 'Reset Password for Department Users', 'Reset Password for All Users'],
};

/** 'all'; or direct reports, plus a department when the `_department` toggle is on; null when the action is not held. */
export type UserActionScope = 'all' | { reports: Set<string>; departmentId: string | null } | null;

/** For each Users action, whom the requester may perform it on. */
export async function userActionScopes(
  requester: ScopeRequester & { departmentId?: string | null },
): Promise<Record<UserAction, UserActionScope>> {
  const perms = requester.permissions as PermissionMatrix | undefined;
  let reports: Set<string> | undefined;
  const out = {} as Record<UserAction, UserActionScope>;
  for (const action of USER_ACTIONS) {
    if (!hasPermission(perms, 'userManagement', action)) out[action] = null;
    else if (hasPermission(perms, 'userManagement', `${action}_all`)) out[action] = 'all';
    else {
      reports ??= new Set(await directReportIds(requester.id));
      const dept = hasPermission(perms, 'userManagement', `${action}_department`) ? requester.departmentId ?? null : null;
      out[action] = { reports, departmentId: dept };
    }
  }
  return out;
}

export const inUserActionScope = (scope: UserActionScope, user: { id: string; departmentId?: string | null }) =>
  scope === 'all'
  || (!!scope && (scope.reports.has(user.id) || (!!scope.departmentId && user.departmentId === scope.departmentId)));

/** Throw 403 unless the requester may perform `action` on the target user. */
export async function assertUserActionScope(
  requester: ScopeRequester & { departmentId?: string | null },
  action: UserAction,
  targetUserId: string,
): Promise<void> {
  const scope = (await userActionScopes(requester))[action];
  if (scope === 'all' || (scope && scope.reports.has(targetUserId))) return;
  if (scope?.departmentId) {
    const u = await prisma.user.findFirst({ where: { id: targetUserId, isDeleted: false }, select: { departmentId: true } });
    if (u && u.departmentId === scope.departmentId) return;
  }
  const [verb, deptToggle, allToggle] = USER_ACTION_LABELS[action];
  throw AppError.forbidden(scope?.departmentId
    ? `You can ${verb} only users in your department and your direct reports. Other users need "${allToggle}".`
    : `You can ${verb} only your direct reports. Others need "${deptToggle}" or "${allToggle}".`);
}

/** Throw 403 unless the target user is within the requester's Users scope. */
export async function assertInUsersScope(
  requester: ScopeRequester & { departmentId?: string | null },
  targetUserId: string,
): Promise<void> {
  const scope = await usersVisibility(requester);
  if (scope.all || scope.reportIds.includes(targetUserId)) return;
  if (scope.departmentId) {
    const u = await prisma.user.findFirst({ where: { id: targetUserId, isDeleted: false }, select: { departmentId: true } });
    if (u && u.departmentId === scope.departmentId) return;
  }
  throw AppError.forbidden('This user is outside your Users scope.');
}
