import { Request, Response, Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { requireAnyPermission } from '../middlewares/rbac.middleware';
import { asyncHandler, sendSuccess } from '../utils/response';
import { teamScope } from '../utils/dataScope';
import { auditPeople, courseOptions, orgStructure, peopleOptions } from '../services/lookup.service';

/**
 * Form pick-lists and name maps, one route per form, each guarded by THAT form's own
 * toggle — never by the module the data lives in. See services/lookup.service.ts for why.
 *
 * To give another form a picker: add `/<form>/<list>` here with the toggle(s) that open the
 * form, and the scope the module applies (pass `userIds` to peopleOptions when the module
 * is team-scoped). Every guard is a real catalog key, so routeGuards.test.ts checks it.
 */
const router = Router();
router.use(authenticate);

const send = (fn: (req: Request) => Promise<unknown>) => asyncHandler(async (req: Request, res: Response) => sendSuccess(res, await fn(req)));

// ── TNI: a TNI can be raised for anyone (TNI has no team scope). ──
router.get('/tni/people', requireAnyPermission('tni', ['create']), send(() => peopleOptions()));
router.get('/tni/courses', requireAnyPermission('tni', ['create']), send(() => courseOptions('published')));

// ── Scheduling: New Schedule (create), OJT / Offline records (complete). Trainers and
//    trainees can come from any department, as before.
router.get('/scheduling/people', requireAnyPermission('scheduling', ['create', 'complete']), send(() => peopleOptions()));

// ── Reports filters. People follow the Reports scope (View = direct reports, View All =
//    everyone), so the filter never offers a person the report itself would leave out.
router.get('/reports/filters', requireAnyPermission('reports', ['view']), send(async (req) => {
  const scope = await teamScope(req.user!, 'reports', 'view');
  const [people, courses, org] = await Promise.all([
    peopleOptions({ userIds: scope.all ? undefined : scope.userIds, includeInactive: true }),
    courseOptions('all'),
    orgStructure('current'),
  ]);
  return { people, courses, departments: org.departments, locations: org.locations, designations: org.designations };
}));

// ── Audit Trail: names for every id an audit row can mention, retired ones included. ──
router.get('/audit/names', requireAnyPermission('auditTrail', ['view']), send(async () => {
  const [people, courses, org] = await Promise.all([auditPeople(), courseOptions('withDeleted'), orgStructure('all')]);
  return { people, courses, ...org };
}));

// ── Announcements: target an announcement at roles. ──
router.get('/announcements/roles', requireAnyPermission('announcements', ['create', 'edit']), send(async () => (await orgStructure('active')).roles));

// ── My Team: add / edit member forms and the JD view's names. ──
router.get('/team/org', requireAnyPermission('team', ['view']), send(() => orgStructure('active')));

// ── Users: the filter and the create/edit form's structure lists (Users → View), and the
//    Reporting Manager picker, which must offer managers from ANY department even to a
//    department-scoped Users viewer — a manager often sits in another department.
router.get('/users/org', requireAnyPermission('userManagement', ['view']), send(() => orgStructure('active')));
router.get('/users/managers', requireAnyPermission('userManagement', ['create', 'edit', 'assign']), send(() => peopleOptions()));

// ── Course page / version history: "changed by" names. ──
router.get('/courses/people-names', requireAnyPermission('courseManagement', ['view']), send(() => peopleOptions({ includeInactive: true })));
router.get('/version-history/people-names', requireAnyPermission('topicVersionHistory', ['view']), send(() => peopleOptions({ includeInactive: true })));

export default router;
