import type { PrismaClient, Prisma } from '@prisma/client';
import {
  PERMISSION_CATALOG,
  canonicalRoleMatrix,
  requiresOf,
  type FactoryRoleKey,
} from '@izlearn/shared';
import { normalizeRoleName } from '../src/utils/roleIdentity';

/**
 * Permission catalog v2 — one-time move of every stored role onto the exact-toggle model
 * (docs/PERMISSIONS_V2.md → "Migration of existing roles").
 *
 * Before v2 a route could be opened by a hidden legacy flag (`read`/`write`/`approve`)
 * derived from ANY "doing" toggle, and several scopes were inferred from unrelated
 * toggles. v2 checks one exact key. This step therefore:
 *
 *   1. computes what each role could EFFECTIVELY do under the old rule (exact key, or —
 *      only when the key was absent — its legacy fallback);
 *   2. stores that as explicit keys, so a legacy-only custom role keeps its access;
 *   3. adds the new keys that replace hidden rules, so nobody loses access on upgrade;
 *   4. adds any dependency a granted toggle now declares (always a view-type toggle);
 *   5. drops keys the catalog no longer has;
 *   6. stamps `factoryKey` on the four built-in roles (for Restore Default).
 *
 * NOT carried forward (bug-only access, per the approved sign-off): Trainee self-unblock,
 * Trainee listing everyone's certificates, completion without signature. These came from
 * derived legacy flags on a module that had granular keys, which step 1 ignores.
 *
 * Marker-guarded: runs exactly once, so later deliberate edits are never re-clobbered.
 * Every changed role gets an AuditTrail PERMISSION_CHANGE row as the SYSTEM actor.
 */
export const PERMISSION_CATALOG_V2_MARKER = 'migration.permission_catalog_v2';

type Matrix = Record<string, Record<string, boolean>>;

/** The pre-v2 fallback table (verb → legacy flag), frozen here. */
const OLD_FALLBACK: Record<string, string> = {
  view: 'read', create: 'write', edit: 'write', archive: 'write', revise: 'write', assign: 'write',
  review: 'approve', approve: 'approve', print: 'print', export: 'export',
};

/** Did the role hold module:action under the OLD rule? */
export function heldBeforeV2(perms: Matrix, module: string, action: string): boolean {
  const m = perms[module];
  if (!m) return false;
  if (m[action] === true) return true;
  if (m[action] === false) return false; // an explicit false always restricted
  const fb = OLD_FALLBACK[action];
  return fb ? m[fb] === true : false;
}

/** The v2 matrix for one stored role, plus a human summary of what was added for it. */
export function migrateMatrixToV2(old: Matrix): { next: Matrix; added: string[]; dropped: string[] } {
  const had = (m: string, a: string) => heldBeforeV2(old, m, a);
  const grants: Matrix = {};
  for (const def of PERMISSION_CATALOG) {
    grants[def.module] = {};
    for (const a of def.actions) grants[def.module][a.key] = had(def.module, a.key);
  }
  const added: string[] = [];
  const grant = (m: string, a: string, why: string) => {
    if (!grants[m] || grants[m][a] === true) return;
    grants[m][a] = true;
    added.push(`${m}:${a} (${why})`);
  };

  // Replacements for hidden rules — keep today's access, now visible.
  if (had('team', 'view')) grant('team', 'reset_password', 'direct supervisors could reset passwords without a toggle');
  if (had('userManagement', 'view')) grant('userManagement', 'view_all', 'View Users showed every user');
  if (had('reports', 'view')) grant('reports', 'view_all', 'reports were organisation-wide');
  const orgWideUserManager =
    had('userManagement', 'edit') || had('userManagement', 'approve') || had('userManagement', 'reset_password');
  if (orgWideUserManager && grants.jobDescription.view) grant('jobDescription', 'view_all', 'Users edit/approve/reset implied org-wide JDs');
  if (orgWideUserManager && grants.assessments.view_others) grant('assessments', 'view_all', 'Users edit/approve/reset implied org-wide attempts');
  // Unblock used to reach anyone; under v2 it is scoped. Keep it org-wide for roles
  // that held it (sign-off item 2: Trainer keeps org-wide unblock).
  if (had('assessments', 'approve')) {
    grant('assessments', 'view_others', 'unblock was organisation-wide');
    grant('assessments', 'view_all', 'unblock was organisation-wide');
  }
  if (had('courseManagement', 'create')) grant('courseManagement', 'clone', 'same trust level as Create');
  if (had('scheduling', 'create')) grant('scheduling', 'complete', 'schedule creators recorded OJT/offline training');
  // Archiving a TNI used to sit under its edit right; it is now its own toggle.
  if (had('tni', 'edit')) grant('tni', 'archive', 'TNI editors could archive and restore TNI records');

  // CV: old `view` meant "own CV" (always allowed now) and, for supervisors, team CVs.
  if (grants.cv.view && had('team', 'view')) {
    grant('cv', 'review', 'CV review was gated by View CV');
  } else if (grants.cv.view && !had('cv', 'view_all')) {
    grants.cv.view = false;
  }

  // Dependencies the catalog now declares — see settleDependencies. (The first version
  // granted every requirement, which handed Trainee view_others on Certificates and
  // Assessments, and Team JD / CV view, because it held their Print toggles —
  // see migration.permission_catalog_v2_closure_fix_v1.)
  const settled = settleDependencies(grants);
  added.push(...settled.implied);

  return { next: canonicalRoleMatrix(grants), added, dropped: settled.dropped };
}

/** A scope toggle (`view`, `view_others`, `view_team`, `view_all`) — whose records you reach. */
export const isScopeToggle = (action: string): boolean => action.startsWith('view');

/**
 * Make a matrix satisfy every declared requirement, in place, without widening access:
 *  - a wider SCOPE missing a narrower one it requires (`view_all` → `view_team`) gets the
 *    narrower one — "all" already covers the team, so nothing new becomes reachable
 *    (every scope toggle requires only scope toggles; permissionCatalog.test pins the catalog);
 *  - an ACTION (print, create, export, review …) missing the scope it requires is switched
 *    OFF — granting the scope would expose other people's records the role never had.
 * Repeats until stable. Returns what was implied (`ref (implied by …)`) and dropped
 * (`module:action (needs …)`).
 */
export function settleDependencies(grants: Matrix): { implied: string[]; dropped: string[] } {
  const implied: string[] = [];
  const dropped: string[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const def of PERMISSION_CATALOG) {
      for (const a of def.actions) {
        if (grants[def.module]?.[a.key] !== true) continue;
        const missing = requiresOf(def.module, a.key).filter((ref) => {
          const [m, act] = ref.split(':');
          return grants[m]?.[act] !== true;
        });
        if (!missing.length) continue;
        if (isScopeToggle(a.key) && missing.every((ref) => isScopeToggle(ref.split(':')[1]))) {
          for (const ref of missing) {
            const [m, act] = ref.split(':');
            grants[m] = grants[m] ?? {};
            grants[m][act] = true;
            implied.push(`${ref} (implied by ${def.module}:${a.key})`);
          }
        } else {
          grants[def.module][a.key] = false;
          dropped.push(`${def.module}:${a.key} (needs ${missing.join(', ')})`);
        }
        changed = true;
      }
    }
  }
  return { implied, dropped };
}

const FACTORY_BY_NAME: Record<string, FactoryRoleKey> = {
  [normalizeRoleName('Supervisor')]: 'supervisor',
  [normalizeRoleName('Trainer')]: 'trainer',
  [normalizeRoleName('Trainee')]: 'trainee',
};

export async function migratePermissionCatalogV2(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: PERMISSION_CATALOG_V2_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });

    // factoryKey is identity, stamped ONCE so Restore Default survives a later rename.
    // The name is consulted only here, at the moment of stamping, and only when exactly
    // one role carries that baseline name (CLAUDE.md → never branch on names at runtime).
    const claimed = new Set(roles.map((r) => r.factoryKey).filter(Boolean));
    const nameCounts = new Map<string, number>();
    for (const r of roles) nameCounts.set(normalizeRoleName(r.roleName), (nameCounts.get(normalizeRoleName(r.roleName)) ?? 0) + 1);

    let changedCount = 0;
    for (const role of roles) {
      const old = (role.permissions ?? {}) as unknown as Matrix;
      const { next, added, dropped } = migrateMatrixToV2(old);

      let factoryKey = role.factoryKey ?? null;
      if (!factoryKey) {
        const candidate: FactoryRoleKey | undefined = role.isSystem
          ? 'superAdmin'
          : nameCounts.get(normalizeRoleName(role.roleName)) === 1 ? FACTORY_BY_NAME[normalizeRoleName(role.roleName)] : undefined;
        if (candidate && !claimed.has(candidate)) {
          factoryKey = candidate;
          claimed.add(candidate);
        }
      }

      const permsChanged = JSON.stringify(sortDeep(old)) !== JSON.stringify(sortDeep(next));
      if (!permsChanged && factoryKey === (role.factoryKey ?? null)) continue;
      await tx.role.update({
        where: { id: role.id },
        data: { permissions: next as Prisma.InputJsonValue, ...(factoryKey ? { factoryKey } : {}) },
      });
      if (permsChanged) {
        changedCount += 1;
        await tx.auditTrail.create({ data: {
          userId: 'SYSTEM', userFullName: 'System', action: 'PERMISSION_CHANGE', entityType: 'Role', entityId: role.id,
          oldValue: { permissions: old } as Prisma.InputJsonValue,
          newValue: { permissions: next, added, dropped } as Prisma.InputJsonValue,
          reasonForChange: 'Permission catalog v2: every toggle is now checked exactly; hidden rules replaced by visible toggles',
        } });
        console.log(`   ✓ ${role.roleName}: moved to permission catalog v2${added.length ? ` (+ ${added.join('; ')})` : ''}`);
      }
    }
    await tx.systemConfig.create({ data: {
      key: PERMISSION_CATALOG_V2_MARKER, value: 'done', updatedBy: 'SYSTEM',
      description: 'Permission catalog v2: exact toggles, explicit scopes, retired toggles removed (docs/PERMISSIONS_V2.md)',
    } });
    console.log(`   ✓ permission catalog v2 applied to ${changedCount} role(s)`);
  });
}

function sortDeep(v: unknown): unknown {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortDeep((v as Record<string, unknown>)[k])]));
}
