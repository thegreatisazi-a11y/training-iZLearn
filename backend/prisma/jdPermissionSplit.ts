import type { PrismaClient, Prisma } from '@prisma/client';
import { canonicalRoleMatrix, deriveLegacyFlags, requiresOf } from '@izlearn/shared';

/**
 * JD, CV and Users permission split (13-Dec-2026). Two one-time, marker-guarded steps that carry
 * every existing role over WITHOUT losing access (the one deliberate gain: a department-scoped
 * Users role also reaches its own direct reports in other departments — see step 2):
 *
 * 1. `migrateJdTemplatesModule` — JD templates moved out of Job Descriptions into their own
 *    module, `jdTemplates`. Each role gets the template rights it had: "View Team JDs &
 *    Templates" → View JD Templates, Create / Edit JD Template → Create / Edit, and the
 *    shared Print / Export toggles → Print / Export JD Templates. Runs early in the release
 *    (before anything rewrites a matrix to the new catalog, which drops the old
 *    `jobDescription:create` / `edit` keys).
 *
 * 2. `migrateChangeScopes` — "View All JDs" used to widen every JD action, so a role holding
 *    View All JDs and Assign / Revise / Withdraw JDs could change anyone's JD. Seeing and
 *    changing are now separate; such a role gets the new "Assign / Revise / Withdraw All JDs"
 *    so it keeps exactly that reach (an administrator can switch it off afterwards). The same
 *    for CVs: View All CVs + Review CV → the new "Review All CVs"; and for each Users action
 *    (Edit, Assign, Activate / Deactivate / Change Roles, Reset Password): View All Users +
 *    the action → its new "… All Users" toggle.
 *
 *    A role WITHOUT View All Users used to see and act on its own department: it gets View
 *    Department Users and, per Users action it holds, "… Department Users". Assign
 *    now also requires View JD Templates, which every assigning role already had (it came
 *    from the same "View Team JDs & Templates" toggle); one is granted if missing rather
 *    than switching Assign off. The retired `jobDescription:create` / `edit` keys are removed.
 *
 * Every changed role gets a SYSTEM PERMISSION_CHANGE audit row with before and after.
 */
export const JD_TEMPLATES_MARKER = 'migration.jd_templates_module_v1';
export const CHANGE_SCOPES_MARKER = 'migration.see_vs_change_scopes_v1';

type Matrix = Record<string, Record<string, boolean>>;
const TEMPLATE_ACTIONS = ['view', 'create', 'edit', 'print', 'export'] as const;

/** Pure: the JD Templates flags a role should get from its current Job Descriptions flags. */
export function templateFlagsFrom(jd: Record<string, boolean> | undefined): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const action of TEMPLATE_ACTIONS) flags[action] = jd?.[action] === true;
  return { ...flags, ...deriveLegacyFlags(flags) };
}

const SPLIT_MODULES = ['jobDescription', 'jdTemplates', 'cv', 'userManagement'] as const;
const USER_ACTIONS = ['edit', 'assign', 'approve', 'reset_password'] as const;

/** Pure: the corrected Job Descriptions, JD Templates and CV modules for one role, and what changed. */
export function splitChangeScopes(current: Matrix): { next: Matrix; changes: string[] } {
  const grants: Matrix = JSON.parse(JSON.stringify(current ?? {}));
  const jd = (grants.jobDescription = grants.jobDescription ?? {});
  const tpl = (grants.jdTemplates = grants.jdTemplates ?? {});
  const changes: string[] = [];
  if (jd.view_all === true && jd.assign === true && !('assign_all' in jd)) {
    jd.assign_all = true;
    changes.push('granted jobDescription:assign_all (View All JDs used to widen Assign / Revise / Withdraw)');
  }
  if (jd.assign === true && tpl.view !== true) {
    tpl.view = true;
    changes.push('granted jdTemplates:view (required by jobDescription:assign)');
  }
  for (const retired of ['create', 'edit']) {
    if (retired in jd) changes.push(`removed jobDescription:${retired} (moved to JD Templates)`);
  }
  const cv = (grants.cv = grants.cv ?? {});
  if (cv.view_all === true && cv.review === true && !('review_all' in cv)) {
    cv.review_all = true;
    changes.push('granted cv:review_all (View All CVs used to widen Review CV)');
  }
  const users = (grants.userManagement = grants.userManagement ?? {});
  // View Users used to mean the own department; it now means direct reports, and the
  // department is its own toggle. A role that saw its department keeps seeing it.
  if (users.view === true && users.view_all !== true && !('view_department' in users)) {
    users.view_department = true;
    // NOTE: View Department Users = own department PLUS direct reports, so a role that only
    // saw its department now also sees its direct reports who sit in another department
    // (a deliberate, narrow widening of the team / department / organisation design).
    changes.push('granted userManagement:view_department (View Users used to show the own department; it now also includes direct reports in other departments)');
  }
  // Each action used to reach whatever View / View All showed: keep that reach.
  for (const action of USER_ACTIONS) {
    if (users[action] !== true) continue;
    if (users.view_all === true && !(`${action}_all` in users)) {
      users[`${action}_all`] = true;
      changes.push(`granted userManagement:${action}_all (View All Users used to widen it)`);
    } else if (users.view_all !== true && users.view_department === true && !(`${action}_department` in users)) {
      users[`${action}_department`] = true;
      changes.push(`granted userManagement:${action}_department (it used to reach the own department)`);
    }
  }
  const canonical = canonicalRoleMatrix(grants);
  const next: Matrix = { ...current };
  for (const mod of SPLIT_MODULES) next[mod] = canonical[mod];
  return { next, changes };
}

async function audit(tx: Prisma.TransactionClient, roleId: string, before: Matrix, after: Matrix, reason: string, modules: readonly string[] = SPLIT_MODULES) {
  await tx.auditTrail.create({ data: {
    userId: 'SYSTEM', userFullName: 'System', action: 'PERMISSION_CHANGE', entityType: 'Role', entityId: roleId,
    oldValue: { permissions: Object.fromEntries(modules.map((m) => [m, before[m] ?? null])) },
    newValue: { permissions: Object.fromEntries(modules.map((m) => [m, after[m] ?? null])) },
    reasonForChange: reason,
  } });
}

export async function migrateJdTemplatesModule(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: JD_TEMPLATES_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });
    for (const role of roles) {
      const before = (role.permissions ?? {}) as unknown as Matrix;
      if (before.jdTemplates) continue; // already has the module (e.g. seeded from the new defaults)
      const after: Matrix = { ...before, jdTemplates: templateFlagsFrom(before.jobDescription) };
      await tx.role.update({ where: { id: role.id }, data: { permissions: after as Prisma.InputJsonValue } });
      await audit(tx, role.id, before, after, 'JD permission split: JD template rights moved to the new JD Templates module, unchanged');
    }
    await tx.systemConfig.create({ data: { key: JD_TEMPLATES_MARKER, value: 'done', updatedBy: 'SYSTEM', description: 'JD template rights copied into the JD Templates module' } });
  });
}

/**
 * 3. `migrateSystemRoleNewKeys` — the built-in administrator role (`Role.isSystem`, never its
 *    name) holds every permission. Step 2 only preserves each role's existing reach, so the
 *    administrator did not get toggles nobody needed before (e.g. the Department levels), and
 *    the role editor's "grant only what you hold" rule then stopped it granting them to
 *    itself. Switches on every toggle introduced by this split for that role. These keys did
 *    not exist before 13-Dec-2026, so no earlier administrator decision is overridden.
 */
export const SYSTEM_ROLE_NEW_KEYS_MARKER = 'migration.system_role_split_keys_v1';
export const SPLIT_NEW_KEYS: Record<string, string[]> = {
  jobDescription: ['assign_all'],
  jdTemplates: ['view', 'create', 'edit', 'print', 'export'],
  cv: ['review_all'],
  userManagement: [
    'view_department',
    'edit_department', 'edit_all', 'assign_department', 'assign_all',
    'approve_department', 'approve_all', 'reset_password_department', 'reset_password_all',
  ],
};

/** Every new key switched on, with whatever each one requires (any module), so the role stays valid. */
export function withAllSplitKeys(current: Matrix): { next: Matrix; modules: string[] } {
  const grants: Matrix = {};
  const queue = Object.entries(SPLIT_NEW_KEYS).flatMap(([mod, keys]) => keys.map((key) => `${mod}:${key}`));
  const seen = new Set<string>();
  while (queue.length) {
    const ref = queue.shift()!;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const [mod, key] = ref.split(':');
    grants[mod] ??= { ...(current[mod] ?? {}) };
    grants[mod][key] = true;
    queue.push(...requiresOf(mod, key));
  }
  const modules = [...new Set([...SPLIT_MODULES, ...Object.keys(grants)])];
  for (const mod of modules) grants[mod] ??= { ...(current[mod] ?? {}) };
  const canonical = canonicalRoleMatrix(grants);
  const next: Matrix = { ...current };
  for (const mod of modules) next[mod] = canonical[mod];
  return { next, modules };
}

export async function migrateSystemRoleNewKeys(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: SYSTEM_ROLE_NEW_KEYS_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false, isSystem: true } });
    for (const role of roles) {
      const before = (role.permissions ?? {}) as unknown as Matrix;
      const { next, modules } = withAllSplitKeys(before);
      if (modules.every((m) => JSON.stringify(next[m]) === JSON.stringify(before[m]))) continue;
      await tx.role.update({ where: { id: role.id }, data: { permissions: next as Prisma.InputJsonValue } });
      await audit(tx, role.id, before, next, 'JD / CV / Users permission split: the built-in administrator role holds every new toggle', modules);
    }
    await tx.systemConfig.create({ data: { key: SYSTEM_ROLE_NEW_KEYS_MARKER, value: 'done', updatedBy: 'SYSTEM', description: 'Built-in administrator role given every toggle added by the JD / CV / Users split' } });
  });
}

/**
 * 4. `migrateSavedDefaults` — "Save as Default" snapshots (`Role.defaultPermissions`) were
 *    left on the old catalog by steps 1–3, so restoring one failed ("Unknown permission:
 *    jobDescription:create") or would have dropped the new "All" / "Department" toggles.
 *    Each pre-split snapshot gets exactly the conversion its role's live matrix got. A
 *    snapshot saved after the split already has `jdTemplates` and every key explicit, so it
 *    is left as it is.
 */
export const SAVED_DEFAULTS_MARKER = 'migration.split_saved_defaults_v1';

export function convertSavedDefault(snapshot: Matrix, isSystem: boolean): Matrix {
  if (snapshot.jdTemplates) return snapshot; // saved after the split
  let next: Matrix = { ...snapshot, jdTemplates: templateFlagsFrom(snapshot.jobDescription) };
  next = splitChangeScopes(next).next;
  if (isSystem) next = withAllSplitKeys(next).next;
  return next;
}

export async function migrateSavedDefaults(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: SAVED_DEFAULTS_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });
    for (const role of roles) {
      if (!role.defaultPermissions) continue;
      const before = role.defaultPermissions as unknown as Matrix;
      const after = convertSavedDefault(before, role.isSystem);
      if (after === before) continue;
      await tx.role.update({ where: { id: role.id }, data: { defaultPermissions: after as Prisma.InputJsonValue } });
      await tx.auditTrail.create({ data: {
        userId: 'SYSTEM', userFullName: 'System', action: 'PERMISSION_CHANGE', entityType: 'Role', entityId: role.id,
        oldValue: { defaultPermissions: before as Prisma.InputJsonValue },
        newValue: { defaultPermissions: after as Prisma.InputJsonValue },
        reasonForChange: 'JD / CV / Users permission split: saved default converted to the new toggles, as the live permissions were',
      } });
    }
    await tx.systemConfig.create({ data: { key: SAVED_DEFAULTS_MARKER, value: 'done', updatedBy: 'SYSTEM', description: 'Saved role defaults converted for the JD / CV / Users permission split' } });
  });
}

export async function migrateChangeScopes(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: CHANGE_SCOPES_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });
    for (const role of roles) {
      const before = (role.permissions ?? {}) as unknown as Matrix;
      const { next, changes } = splitChangeScopes(before);
      if (SPLIT_MODULES.every((m) => JSON.stringify(next[m]) === JSON.stringify(before[m]))) continue;
      await tx.role.update({ where: { id: role.id }, data: { permissions: next as Prisma.InputJsonValue } });
      await audit(tx, role.id, before, next, `JD / CV / Users permission split: seeing and changing are scoped separately${changes.length ? ` (${changes.join('; ')})` : ''}`);
    }
    await tx.systemConfig.create({ data: { key: CHANGE_SCOPES_MARKER, value: 'done', updatedBy: 'SYSTEM', description: 'Roles that could change every JD / review every CV / act on every user keep that reach via the new "All" toggles' } });
  });
}
