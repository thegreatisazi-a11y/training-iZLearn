import { Request, Response, NextFunction } from 'express';
import { AppError, asyncHandler } from '../utils/response';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import { recordEvent } from '../services/auditTrail.service';

/**
 * 21 CFR Part 11 §11.10(g) — authority checks against the session's selected
 * role only. Denials retain that role's snapshot in the audit context.
 *
 * Checks ONE exact catalog action (see utils/permissions.hasPermission — no legacy
 * read/write fallback). `action` must be a key listed for `module` in PERMISSION_CATALOG;
 * permissionGuards.test.ts enforces that for every route.
 */
export function requirePermission(module: string, action: string) {
  return asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw AppError.unauthorized();
    if (!hasPermission(req.user.permissions, module, action)) {
      await recordEvent({
        action: 'ACCESS_DENIED',
        entityType: 'Module',
        entityId: module,
        newValue: { requiredAction: action, roles: req.user.roleNames },
      });
      throw AppError.forbidden(`You do not have "${action}" permission on ${module}.`);
    }
    next();
  });
}

/**
 * Kept as an alias: since permission catalog v2 every check is exact, so this is now
 * identical to requirePermission. Existing call sites read as documentation that the
 * action must never be implied by another.
 */
export const requireExactPermission = requirePermission;

/**
 * Passes when ANY of the listed actions is granted — for a route several toggles may
 * reach, where the service then decides which applies (e.g. attendance POST marks new
 * rows with `create` and re-marks existing ones with `edit`).
 */
export function requireAnyPermission(module: string, actions: string[]) {
  return asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw AppError.unauthorized();
    if (!hasAnyPermission(req.user.permissions, module, actions)) {
      await recordEvent({
        action: 'ACCESS_DENIED',
        entityType: 'Module',
        entityId: module,
        newValue: { requiredAction: actions.join('|'), roles: req.user.roleNames },
      });
      throw AppError.forbidden(`You do not have "${actions.join('" or "')}" permission on ${module}.`);
    }
    next();
  });
}

/**
 * Require an extra action only when a PATCH actually flips the record's `isActive` — a
 * master entry's edit form always sends `isActive` back unchanged, but changing it is
 * "Activate / Deactivate" (archive), not a plain edit. Use after the route's main guard.
 */
export function requirePermissionIfActiveChanges(
  module: string,
  action: string,
  loadCurrent: (id: string) => Promise<{ isActive: boolean } | null>,
) {
  const guard = requirePermission(module, action);
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const wanted = req.body?.isActive;
    if (typeof wanted === 'boolean') {
      const current = await loadCurrent(req.params.id);
      if (current && current.isActive !== wanted) return guard(req, res, next);
    }
    next();
  });
}

/**
 * DELIBERATELY REMOVED — `requireRole(...names)`.
 *
 * It matched role NAMES with an exact string compare, so every guard using it broke
 * silently the moment a role was renamed in Roles & Access Control ('SUPER_ADMIN' ->
 * 'Super Admin'), and it could never work for a role an organisation created from
 * scratch under its own name. Manual backup/restore was unreachable for exactly this
 * reason.
 *
 * Authorization is permission-driven: gate routes on `requirePermission` /
 * `requireExactPermission` against a module in PERMISSION_CATALOG. Where a guard must
 * identify the built-in administrator (privilege escalation), key on the `Role.isSystem`
 * flag via `holdsSystemRole()` — never on a name.
 */
