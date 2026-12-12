import { PERMISSION_CATALOG, type PermissionMatrix } from '@izlearn/shared';
import { hasPermission, mergePermissions } from './permissions';

/**
 * May an actor hand out these roles (assign them to a user, or approve a request that
 * asks for them)? Only if the actor holds every catalog toggle the roles grant.
 *
 * Exact catalog keys only (permission catalog v2): the derived legacy flags
 * (read/write/...) and retired or unknown keys grant nothing, so they are not compared.
 * Scheduling `view_team` / `view_all` are ordinary catalog keys now, so they need no
 * special case.
 */
export function canGrantRolePermissions(
  actorPermissions: PermissionMatrix | undefined,
  requestedPermissions: Array<PermissionMatrix | null | undefined>,
): boolean {
  const requested = mergePermissions(requestedPermissions) as unknown as Record<string, Record<string, boolean>>;
  for (const def of PERMISSION_CATALOG) {
    for (const a of def.actions) {
      if (requested[def.module]?.[a.key] !== true) continue;
      if (!hasPermission(actorPermissions, def.module, a.key)) return false;
    }
  }
  return true;
}

/** Notification recipients and approve/reject handlers share this exact decision policy. */
export function canDecideUserRequest(
  actorPermissions: PermissionMatrix | undefined,
  requestedPermissions: Array<PermissionMatrix | null | undefined>,
): boolean {
  return hasPermission(actorPermissions, 'userRequests', 'approve') &&
    canGrantRolePermissions(actorPermissions, requestedPermissions);
}
