import type { PrismaClient, Prisma } from '@prisma/client';
import { canonicalRoleMatrix } from '@izlearn/shared';
import { isScopeToggle, settleDependencies } from './permissionCatalogV2';

/**
 * One-time correction of the first permission catalog v2 migration.
 *
 * That migration satisfied each toggle's declared requirement by GRANTING it. Every
 * requirement is a view / scope toggle, so a role that held only a Print toggle came out
 * able to see other people's records: the live Trainee role gained
 * `certificates:view_others`, `assessments:view_others`, `jobDescription:view` and
 * `cv:view`; Training Coordinator gained `cv:view`. docs/PERMISSIONS_V2.md had signed off
 * the opposite ("Trainee loses access to other people's certificates").
 *
 * For each role this step:
 *   1. reads what the v2 migration added "required by" an ACTION toggle (print, create …)
 *      from its own SYSTEM audit row. A narrower scope required by a wider one
 *      (`scheduling:view_team` for `view_all`) widened nothing and is left alone;
 *   2. switches each such key off again — unless a person granted it deliberately after
 *      the migration (a later non-SYSTEM PERMISSION_CHANGE row turned it on), which is an
 *      administrator's decision and is kept;
 *   3. settles every requirement on EVERY role (`settleDependencies`): an action whose
 *      scope is now missing is switched off — this also applies Generate Certificate's new
 *      requirement, View Team Certificates; a wider scope gets the narrower one it implies.
 *
 * It never widens access. Marker-guarded; every changed role gets a SYSTEM
 * PERMISSION_CHANGE audit row listing exactly what was switched off and why.
 */
export const CLOSURE_FIX_MARKER = 'migration.permission_catalog_v2_closure_fix_v1';
const V2_REASON_PREFIX = 'Permission catalog v2';
const REQUIRED_BY = /^(\w+):(\w+) \(required by (\w+):(\w+)\)$/;

type Matrix = Record<string, Record<string, boolean>>;
interface AuditRow { userId: string; reasonForChange: string | null; oldValue: unknown; newValue: unknown; timestamp: Date }

const permsOf = (v: unknown): Matrix => ((v as { permissions?: Matrix } | null)?.permissions ?? {}) as Matrix;

/** The keys the v2 migration granted only to satisfy an ACTION's requirement, from its audit row. */
export function closureGrantsFromAudit(v2Row: AuditRow | undefined): string[] {
  const added = (v2Row?.newValue as { added?: unknown } | null)?.added;
  if (!Array.isArray(added)) return [];
  return added.flatMap((entry) => {
    const m = typeof entry === 'string' ? REQUIRED_BY.exec(entry) : null;
    return m && !isScopeToggle(m[4]) ? [`${m[1]}:${m[2]}`] : [];
  });
}

/** Keys a PERSON switched on after the v2 migration (they stay). */
export function deliberateGrantsAfter(rows: AuditRow[]): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    if (row.userId === 'SYSTEM') continue;
    const before = permsOf(row.oldValue);
    const after = permsOf(row.newValue);
    for (const [mod, actions] of Object.entries(after)) {
      for (const [act, on] of Object.entries(actions ?? {})) {
        if (on === true && before[mod]?.[act] !== true) out.add(`${mod}:${act}`);
      }
    }
  }
  return out;
}

/** Pure: the corrected matrix for one role, and what was switched off. */
export function correctRoleMatrix(current: Matrix, closureGrants: string[], keep: Set<string>): { next: Matrix; removed: string[] } {
  const grants: Matrix = JSON.parse(JSON.stringify(current ?? {}));
  const removed: string[] = [];
  for (const key of closureGrants) {
    const [mod, act] = key.split(':');
    if (grants[mod]?.[act] !== true || keep.has(key)) continue;
    grants[mod][act] = false;
    removed.push(`${key} (granted by the v2 migration only to satisfy a requirement)`);
  }
  const settled = settleDependencies(grants);
  removed.push(...settled.dropped, ...settled.implied.map((x) => `granted ${x}`));
  return { next: canonicalRoleMatrix(grants), removed };
}

export async function migratePermissionCatalogV2ClosureFix(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (await tx.systemConfig.findUnique({ where: { key: CLOSURE_FIX_MARKER } })) return;
    const roles = await tx.role.findMany({ where: { isDeleted: false } });
    let changed = 0;
    for (const role of roles) {
      const rows = (await tx.auditTrail.findMany({
        where: { entityType: 'Role', entityId: role.id, action: 'PERMISSION_CHANGE' },
        orderBy: { timestamp: 'asc' },
      })) as AuditRow[];
      const v2Index = rows.findIndex((r) => r.userId === 'SYSTEM' && (r.reasonForChange ?? '').startsWith(V2_REASON_PREFIX));
      const closureGrants = v2Index >= 0 ? closureGrantsFromAudit(rows[v2Index]) : [];
      const keep = deliberateGrantsAfter(v2Index >= 0 ? rows.slice(v2Index + 1) : []);

      const current = (role.permissions ?? {}) as unknown as Matrix;
      const { next, removed } = correctRoleMatrix(current, closureGrants, keep);
      if (!removed.length) continue;
      await tx.role.update({ where: { id: role.id }, data: { permissions: next as Prisma.InputJsonValue } });
      await tx.auditTrail.create({ data: {
        userId: 'SYSTEM', userFullName: 'System', action: 'PERMISSION_CHANGE', entityType: 'Role', entityId: role.id,
        oldValue: { permissions: current } as Prisma.InputJsonValue,
        newValue: { permissions: next, removed } as Prisma.InputJsonValue,
        reasonForChange: 'Permission catalog v2 correction: requirements are no longer satisfied by granting view or scope toggles; a toggle whose requirement is not held is switched off',
      } });
      changed += 1;
      console.log(`   ✓ ${role.roleName}: corrected — ${removed.join('; ')}`);
    }
    await tx.systemConfig.create({ data: {
      key: CLOSURE_FIX_MARKER, value: 'done', updatedBy: 'SYSTEM',
      description: 'Remove view/scope toggles the first permission catalog v2 migration granted only to satisfy a requirement',
    } });
    console.log(`   ✓ permission catalog v2 correction applied to ${changed} role(s)`);
  });
}
