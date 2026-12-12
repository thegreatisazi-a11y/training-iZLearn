import { prisma } from '../config/prisma';

/**
 * Pick-lists and name maps for forms that need data owned by ANOTHER module.
 *
 * A form must not borrow another module's screen list to fill a dropdown. The TNI form used
 * `GET /api/users`, which is guarded by Users → View, so a TNI creator without access to
 * the Users module saw an empty "Select user" list — and the only workaround, granting
 * Users → View, opens the whole Users module (emails, roles, account status, actions) just
 * to populate one dropdown. Scheduling, Reports, Audit Trail, Announcements, My Team, the
 * Users form itself (departments, roles, reporting managers) and the course page had the
 * same dependency on Users, Master Setup or Roles.
 *
 * Instead each form gets a lookup route guarded by ITS OWN toggle (routes/lookup.routes.ts),
 * returning only what a picker or a name needs — never emails, account state or permissions.
 * A cross-module `requires` in the permission catalog is for a real dependency (you cannot
 * meaningfully do B without A); "I need a list of names to fill a form" is not one.
 */
export interface PersonOption {
  id: string;
  fullName: string;
  employeeId: string;
  department: string | null;
  isActive: boolean;
}
export interface NamedOption { id: string; name: string; isActive: boolean }
export interface CourseOption { id: string; title: string; code: string; status: string }

export interface PeopleQuery {
  /** Limit to these users (a module's team scope). Omit for everyone. */
  userIds?: string[];
  /** Include deactivated accounts (name maps); pickers leave it off. */
  includeInactive?: boolean;
}

export async function peopleOptions(q: PeopleQuery = {}): Promise<PersonOption[]> {
  const users = await prisma.user.findMany({
    where: {
      isDeleted: false,
      ...(q.includeInactive ? {} : { isActive: true }),
      ...(q.userIds ? { id: { in: q.userIds } } : {}),
    },
    select: { id: true, fullName: true, employeeId: true, departmentId: true, isActive: true },
    orderBy: { fullName: 'asc' },
  });
  const deptIds = Array.from(new Set(users.map((u) => u.departmentId).filter(Boolean)));
  const depts = deptIds.length
    ? await prisma.department.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } })
    : [];
  const dName = new Map(depts.map((d) => [d.id, d.name]));
  return users.map((u) => ({
    id: u.id,
    fullName: u.fullName,
    employeeId: u.employeeId,
    department: dName.get(u.departmentId) ?? null,
    isActive: u.isActive,
  }));
}

/** Audit Trail also filters and labels by login name, which its rows already show. */
export async function auditPeople() {
  return prisma.user.findMany({
    select: { id: true, fullName: true, employeeId: true, windowsUsername: true, isActive: true },
    orderBy: { fullName: 'asc' },
  });
}

/**
 * Courses. `published` = what a learner can be trained on (pickers that create training);
 * otherwise every non-deleted course (filters over history, e.g. reports); `withDeleted`
 * for name maps over records that may point at a deleted course (audit trail).
 */
export async function courseOptions(mode: 'published' | 'all' | 'withDeleted'): Promise<CourseOption[]> {
  const topics = await prisma.trainingTopic.findMany({
    where: mode === 'withDeleted' ? {} : { isDeleted: false, ...(mode === 'published' ? { status: 'PUBLISHED' } : {}) },
    select: { id: true, title: true, topicNumber: true, topicCode: true, status: true },
    orderBy: { title: 'asc' },
  });
  return topics.map((t) => ({ id: t.id, title: t.title, code: t.topicNumber ?? t.topicCode, status: t.status }));
}

/**
 * Organisation structure: departments, locations, designations and roles.
 * 'active' for form pickers (you can't assign someone to a retired department — and what
 * the borrowed lists returned before); 'current' adds deactivated entries, for filters over
 * past records; 'all' adds deleted ones too, for name maps (audit rows may name anything).
 */
export async function orgStructure(mode: 'active' | 'current' | 'all') {
  const live = mode === 'active' ? { isDeleted: false, isActive: true } : mode === 'current' ? { isDeleted: false } : {};
  const [departments, locations, designations, roles] = await Promise.all([
    prisma.department.findMany({ where: live, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.location.findMany({ where: live, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.designationMaster.findMany({ where: live, select: { id: true, displayName: true, isActive: true }, orderBy: { displayName: 'asc' } }),
    prisma.role.findMany({ where: live, select: { id: true, roleName: true, isActive: true }, orderBy: { roleName: 'asc' } }),
  ]);
  return {
    departments: departments as NamedOption[],
    locations: locations as NamedOption[],
    designations: designations.map((d) => ({ id: d.id, name: d.displayName, isActive: d.isActive })),
    roles: roles.map((r) => ({ id: r.id, name: r.roleName, isActive: r.isActive })),
  };
}
