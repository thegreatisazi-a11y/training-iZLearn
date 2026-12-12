import type { PermissionMatrix } from '@izlearn/shared';

/**
 * Union of multiple role permission matrices — access is granted if ANY role
 * allows it. Every key present in any matrix (the 10 granular verbs plus the
 * legacy read/write/approve/print/export) is OR-merged generically.
 */
export function mergePermissions(matrices: Array<PermissionMatrix | null | undefined>): PermissionMatrix {
  const merged: Record<string, Record<string, boolean>> = {};
  for (const m of matrices) {
    if (!m) continue;
    for (const [mod, flags] of Object.entries(m)) {
      if (!merged[mod]) merged[mod] = {};
      for (const [key, val] of Object.entries((flags ?? {}) as Record<string, boolean>)) {
        merged[mod][key] = merged[mod][key] || Boolean(val);
      }
    }
  }
  return merged as unknown as PermissionMatrix;
}

/**
 * Check one EXACT catalog action ("courseManagement", "approve"). Nothing else grants it:
 * no fallback to the legacy read/write/approve flags and no inference from other actions.
 *
 * Permission catalog v2: the fallback used to let any "doing" toggle (which derives
 * `write`) re-open a route whose own toggle was switched off — e.g. a Trainee holding
 * `assessments:take` could unblock themselves. Every stored role now holds every catalog
 * action explicitly (the release migration `permission_catalog_v2` back-fills older
 * matrices), so an absent key simply means "not granted".
 *
 * Never pass a legacy key ('read' / 'write') — permissionGuards.test.ts fails the build
 * if a route does.
 */
export function hasPermission(perms: PermissionMatrix | undefined, module: string, action: string): boolean {
  if (!perms) return false;
  return (perms as unknown as Record<string, Record<string, boolean> | undefined>)[module]?.[action] === true;
}

/** True when ANY of the listed actions on the module is granted. */
export function hasAnyPermission(perms: PermissionMatrix | undefined, module: string, actions: string[]): boolean {
  return actions.some((a) => hasPermission(perms, module, a));
}
