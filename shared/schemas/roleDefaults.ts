/**
 * Factory default permission matrices for the four built-in roles.
 *
 * One copy, used by: the seed (creating the roles on a fresh install), the permission
 * catalog migration (back-filling new actions), and "Restore Default" in Roles & Access
 * Control when a built-in role has no saved default of its own.
 *
 * A built-in role is identified by `Role.factoryKey` (stamped once by the seed/release),
 * NEVER by its name: an organisation may rename "Supervisor" to anything, and Restore
 * Default must still find its factory matrix. See CLAUDE.md → Authorization.
 *
 * Defaults follow docs/PERMISSIONS_V2.md (approved 11-Dec-2026).
 */
import { PARKED_PERMISSION_MODULES, PERMISSION_CATALOG } from './permissionCatalog';
import { deriveLegacyFlags } from './enums';

export type FactoryRoleKey = 'superAdmin' | 'supervisor' | 'trainer' | 'trainee';
type Flags = Record<string, boolean>;
export type RoleMatrix = Record<string, Flags>;

/**
 * Build one module's flags from its granted action keys, plus the derived legacy flags.
 * The real catalog keys are spread LAST so they always win: a derived legacy `approve`
 * (which `review` also produces) must never overwrite a module's own `approve` toggle.
 */
function moduleFlags(actionKeys: string[], granted: string[]): Flags {
  const f: Flags = {};
  for (const a of actionKeys) f[a] = granted.includes(a);
  return { ...deriveLegacyFlags(f), ...f };
}

/**
 * Canonicalise any stored or submitted matrix onto the catalog: every catalog action is
 * stored explicitly (true only if the input held exactly `true`), legacy flags are
 * re-derived, and keys the catalog does not define are dropped.
 */
export function canonicalRoleMatrix(input: Record<string, Record<string, boolean> | undefined> | null | undefined): RoleMatrix {
  const out: RoleMatrix = {};
  for (const def of PERMISSION_CATALOG) {
    const keys = def.actions.map((a) => a.key);
    const src = input?.[def.module] ?? {};
    out[def.module] = moduleFlags(keys, keys.filter((k) => src[k] === true));
  }
  for (const mod of PARKED_PERMISSION_MODULES) {
    if (input?.[mod]) out[mod] = { ...(input[mod] as Flags) };
  }
  return out;
}

/**
 * Build a full permission matrix over the catalog: every catalog action is stored
 * explicitly (true/false), a module mapped to 'all' grants every action, an omitted
 * module grants nothing. Only real catalog actions are ever stored.
 */
export function buildRoleMatrix(grants: Record<string, string[] | 'all'>): RoleMatrix {
  const out: RoleMatrix = {};
  for (const def of PERMISSION_CATALOG) {
    const keys = def.actions.map((a) => a.key);
    const g = grants[def.module];
    out[def.module] = moduleFlags(keys, g === 'all' ? keys : g ?? []);
  }
  return out;
}

/** Every catalog action on every module. */
export function fullRoleMatrix(): RoleMatrix {
  const grants: Record<string, 'all'> = {};
  for (const def of PERMISSION_CATALOG) grants[def.module] = 'all';
  return buildRoleMatrix(grants);
}

export interface FactoryRoleDefinition {
  factoryKey: FactoryRoleKey;
  /** Name used when the seed first creates the role. Renaming it later is harmless. */
  roleName: string;
  description: string;
  isSystem?: boolean;
  grants: Record<string, string[] | 'all'> | 'all';
}

export const FACTORY_ROLE_DEFINITIONS: FactoryRoleDefinition[] = [
  {
    factoryKey: 'superAdmin',
    // Role names are user-visible (Topbar, Users list, Profile), so they are Title Case.
    roleName: 'Super Admin',
    description: 'Full, unrestricted access to every module.',
    // The built-in administrator role: renameable, never deletable, and the anchor the
    // privilege-escalation guards key on (Role.isSystem).
    isSystem: true,
    grants: 'all',
  },
  {
    factoryKey: 'supervisor',
    roleName: 'Supervisor',
    description: 'User & team management, JD/TNI assignment & approval, training oversight and reports.',
    grants: {
      // Sees every user (view_all) but is view-only in Users; team members are managed
      // from My Team, which is limited to direct reports (no team:view_all).
      userManagement: ['view', 'view_all', 'print', 'export'],
      userRequests: ['view', 'approve'],
      team: ['view', 'create', 'edit', 'deactivate', 'reset_password', 'approve', 'mark_not_required', 'print', 'export'],
      roleManagement: ['view'],
      masterSetup: ['view'],
      courseManagement: ['view'],
      materialManagement: ['view'],
      topicVersionHistory: ['view'],
      scheduling: ['view', 'view_team', 'create', 'edit', 'assign', 'complete'],
      attendance: ['view', 'create', 'edit'],
      tni: ['view', 'create', 'edit', 'archive', 'assign', 'approve', 'print', 'export'],
      // Team JDs only (no view_all / assign_all); templates are read for assigning from one.
      jobDescription: ['view', 'assign', 'print', 'export'],
      jdTemplates: ['view', 'print', 'export'],
      cv: ['view', 'review'],
      assessments: ['view', 'view_others'],
      certificates: ['view', 'view_others', 'print', 'export'],
      reports: ['view', 'view_all', 'print', 'export'],
      auditTrail: ['view', 'export'],
      feedback: ['view'],
      announcements: ['view', 'create'],
    },
  },
  {
    factoryKey: 'trainer',
    roleName: 'Trainer',
    description: 'Creates courses, question banks and materials; handles TNI/course authoring.',
    grants: {
      courseManagement: ['view', 'create', 'edit', 'clone', 'approve', 'archive', 'print', 'export'],
      materialManagement: ['view', 'create', 'edit', 'archive'],
      topicVersionHistory: ['view', 'export'],
      questionBank: 'all',
      scheduling: ['view', 'view_team', 'view_all', 'create', 'edit', 'complete'],
      attendance: ['view', 'create', 'edit'],
      tni: ['view', 'create', 'edit', 'archive'],
      // Unblock reaches the whole organisation (as before the v2 catalog), so the Trainer
      // also sees the attempts it unblocks.
      assessments: ['view', 'view_others', 'view_all', 'approve'],
      certificates: ['view'],
      jobDescription: ['view'],
      jdTemplates: ['view'],
      feedback: ['view', 'create'],
      announcements: ['view'],
      reports: ['view', 'view_all', 'print', 'export'],
    },
  },
  {
    factoryKey: 'trainee',
    roleName: 'Trainee',
    description: 'Takes assigned training & assessments, acknowledges JD, owns CV.',
    grants: {
      // Own CV, JD, results and certificates are always available — no toggles needed.
      courseManagement: ['view'],
      topicVersionHistory: ['view'],
      materialManagement: ['view'],
      assessments: ['view'],
      // Own schedules, OJT and offline records only (View Own Scheduling).
      scheduling: ['view'],
      certificates: ['view'],
      // Trainees only SUBMIT feedback (an open route); they cannot manage feedback forms.
      feedback: ['view'],
      announcements: ['view'],
    },
  },
];

/** The factory matrix for a built-in role, or null for an unknown key. */
export function factoryMatrix(key: string | null | undefined): RoleMatrix | null {
  const def = FACTORY_ROLE_DEFINITIONS.find((d) => d.factoryKey === key);
  if (!def) return null;
  return def.grants === 'all' ? fullRoleMatrix() : buildRoleMatrix(def.grants);
}
