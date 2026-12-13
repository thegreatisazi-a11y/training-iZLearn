import { Request, Response } from 'express';
import { readUploadBuffer } from '../middlewares/upload.middleware';
import { parseTableFormat, sendTableExport } from '../utils/exportTable';
import { getOrgInfo } from '../services/systemConfig.service';
import { asyncHandler, sendSuccess, sendCreated, sendPaginated, AppError } from '../utils/response';
import { prisma } from '../config/prisma';
import { paginationQuery, userRequestDecisionSchema } from '@izlearn/shared';
import { exportToCsv } from '../utils/csvExporter';
import { exportToExcel } from '../utils/excelExporter';
import { recordEvent } from '../services/auditTrail.service';
import { hasOrgWideScope } from '../utils/accessScope';
import { assertInUsersScope, assertUserActionScope, inUserActionScope, userActionScopes, usersVisibility } from '../utils/dataScope';
import { hasPermission } from '../utils/permissions';
import type { PermissionMatrix } from '@izlearn/shared';
import * as svc from '../services/user.service';
import { exportFilename } from '@izlearn/shared';

/**
 * Users-list scope (docs/PERMISSIONS_V2.md): `view_all` → every user; `view` → the
 * requester's DIRECT REPORTS; `view_department` adds their own department
 * (dataScope.ts → usersVisibility). A Department filter narrows within that scope — it
 * never widens it.
 *
 * Before catalog v2 both toggles derived the same `read` flag and this checked `read`,
 * so "View Users" and "View All Users" were indistinguishable.
 */
async function userScope(req: Request): Promise<svc.UserListScope> {
  const filter = typeof req.query.departmentId === 'string' && req.query.departmentId ? req.query.departmentId : undefined;
  const scope = await usersVisibility(req.user!);
  if (scope.all) return { all: true, departmentId: filter };
  return { departmentId: filter, visible: { departmentId: scope.departmentId, reportIds: scope.reportIds } };
}

/**
 * "Edit User" covers general fields; the reporting manager and functional roles are
 * "Assign Reporting Manager / Functional Role". Each field that actually CHANGES needs
 * its own toggle — compared with the stored record, because the edit form always sends
 * every field.
 */
const ASSIGN_FIELDS = ['supervisorId', 'designationId', 'designationIds'] as const;
const IGNORED_FIELDS = new Set(['reasonForChange', 'signature']);
async function assertUserEditRights(req: Request) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const current = (await prisma.user.findFirst({ where: { id: req.params.id, isDeleted: false } })) as Record<string, unknown> | null;
  if (!current) throw AppError.notFound('User not found');
  const norm = (v: unknown) =>
    Array.isArray(v) ? JSON.stringify([...v].map(String).sort()) : v === '' || v === undefined ? null : JSON.stringify(v);
  const changed = Object.keys(body).filter((k) => {
    if (IGNORED_FIELDS.has(k) || body[k] === undefined) return false;
    if (k === 'designationIds') {
      const stored = Array.isArray(current.designationIds) ? current.designationIds : current.designationId ? [current.designationId] : [];
      return norm(body[k]) !== norm(stored);
    }
    return norm(body[k]) !== norm(current[k] ?? null);
  });
  const needsAssign = changed.some((k) => (ASSIGN_FIELDS as readonly string[]).includes(k));
  const needsEdit = changed.some((k) => !(ASSIGN_FIELDS as readonly string[]).includes(k));
  if (needsAssign && !hasPermission(req.user!.permissions, 'userManagement', 'assign')) {
    throw AppError.forbidden('Assign Reporting Manager / Functional Role permission is required to change the manager or functional role.');
  }
  if (needsEdit && !hasPermission(req.user!.permissions, 'userManagement', 'edit')) {
    throw AppError.forbidden('Edit User permission is required to change these details.');
  }
  // Each action reaches direct reports, or everyone with its own "… All Users" toggle.
  if (needsAssign) await assertUserActionScope(req.user!, 'assign', req.params.id);
  if (needsEdit) await assertUserActionScope(req.user!, 'edit', req.params.id);
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  const q = { ...paginationQuery.parse(req.query), isActive: req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined };
  const r = await svc.listUsers(q, await userScope(req));
  // What the requester may DO to each row (seeing a user does not mean being able to act on
  // them), so the screen shows only the buttons the server would accept.
  const scopes = await userActionScopes(req.user!);
  const data = r.data.map((u) => ({
    ...u,
    can: {
      edit: inUserActionScope(scopes.edit, u),
      assign: inUserActionScope(scopes.assign, u),
      approve: inUserActionScope(scopes.approve, u),
      reset_password: inUserActionScope(scopes.reset_password, u) && u.id !== req.user!.id,
    },
  }));
  sendPaginated(res, data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

const EXPORT_COLUMNS = [
  { header: 'Employee ID', key: 'employeeId' },
  { header: 'Full Name', key: 'fullName' },
  { header: 'Username', key: 'username' },
  { header: 'Email', key: 'email' },
  { header: 'Department', key: 'department' },
  { header: 'Location', key: 'location' },
  { header: 'Roles', key: 'roles' },
  { header: 'Status', key: 'status' },
];

/** CR-12: export the (filtered, all-rows) users list as Excel or CSV. */
export const exportUsers = asyncHandler(async (req: Request, res: Response) => {
  const format = String(req.query.format || 'xlsx').toLowerCase();
  const q = paginationQuery.parse(req.query);
  const users = await svc.listUsersForExport(q, await userScope(req));
  const rows = users.map((u) => ({
    employeeId: u.employeeId,
    fullName: u.fullName,
    username: u.windowsUsername,
    email: u.email ?? '',
    department: u.departmentName ?? '',
    location: u.locationName ?? '',
    roles: u.roleNames.join(', '),
    status: u.isActive ? 'Active' : 'Inactive',
  }));

  await recordEvent({ action: 'EXPORT', entityType: 'User', entityId: 'list', newValue: { format, count: rows.length } });

  const generatedBy = req.user?.fullName;
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFilename('users', 'csv')}"`);
    return res.send(exportToCsv(EXPORT_COLUMNS, rows, { generatedBy }));
  }
  const buf = await exportToExcel(EXPORT_COLUMNS, rows, 'Users', 'Users', {
    generatedBy,
    generatedByEmployeeId: req.user!.employeeId,
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${exportFilename('users', 'xlsx')}"`);
  return res.send(buf);
});

export const listRequests = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const r = await svc.listRequests(q);
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const getRequest = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getRequest(req.params.id));
});

export const createRequest = asyncHandler(async (req: Request, res: Response) => {
  const r = await svc.createUserRequest(req.body, req.user!.id);
  sendCreated(res, r, 'User-creation request submitted for approval');
});

export const decideRequest = asyncHandler(async (req: Request, res: Response) => {
  const input = userRequestDecisionSchema.parse(req.body);
  const r = await svc.decideRequest(req.params.id, input, req);
  sendSuccess(res, r, `Request ${input.decision === 'APPROVE' ? 'approved' : 'rejected'}`);
});

export const checkRequestDecision = asyncHandler(async (req: Request, res: Response) => {
  const { decision } = userRequestDecisionSchema.pick({ decision: true }).parse(req.body);
  sendSuccess(res, await svc.checkRequestDecision(req.params.id, decision, req));
});

export const get = asyncHandler(async (req: Request, res: Response) => {
  if (req.params.id !== req.user!.id) await assertInUsersScope(req.user!, req.params.id);
  sendSuccess(res, await svc.getUser(req.params.id));
});

// Item F: the logged-in user's own full profile (self-scoped — no management permission).
export const myProfile = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getMyProfile(req.user!.id));
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  await assertUserEditRights(req);
  await assertInUsersScope(req.user!, req.params.id);
  sendSuccess(res, await svc.updateUser(req.params.id, req.body, req), 'User updated');
});

export const changeRoles = asyncHandler(async (req: Request, res: Response) => {
  await assertInUsersScope(req.user!, req.params.id);
  await assertUserActionScope(req.user!, 'approve', req.params.id);
  const r = await svc.changeRoles(req.params.id, req.body.roleIds, req);
  sendSuccess(res, r, 'Roles updated');
});

export const activate = asyncHandler(async (req: Request, res: Response) => {
  await assertInUsersScope(req.user!, req.params.id);
  await assertUserActionScope(req.user!, 'approve', req.params.id);
  sendSuccess(res, await svc.activateUser(req.params.id, req), 'User activated');
});

export const deactivate = asyncHandler(async (req: Request, res: Response) => {
  await assertInUsersScope(req.user!, req.params.id);
  await assertUserActionScope(req.user!, 'approve', req.params.id);
  sendSuccess(res, await svc.deactivateUser(req.params.id, req), 'User deactivated');
});

// S5: edit / deactivate a team member from My Team (hierarchy-scoped in the service).
/**
 * Load a team member for the My Team edit form. Guarded by team:edit and the same hierarchy
 * check as the update itself, so editing a team member does not need Users → View (which
 * the form used to borrow through GET /users/:id).
 */
export const getTeamMember = asyncHandler(async (req: Request, res: Response) => {
  await svc.assertTeamManageAccess({ id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> }, req.params.id);
  sendSuccess(res, await svc.getUser(req.params.id));
});
export const updateTeamMember = asyncHandler(async (req: Request, res: Response) => {
  await svc.assertTeamManageAccess({ id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> }, req.params.id);
  sendSuccess(res, await svc.updateUser(req.params.id, req.body, req), 'Team member updated');
});
export const deactivateTeamMember = asyncHandler(async (req: Request, res: Response) => {
  await svc.assertTeamManageAccess({ id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> }, req.params.id);
  sendSuccess(res, await svc.deactivateUser(req.params.id, req), 'Team member deactivated');
});

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.resetPassword(req.params.id, req), 'Password reset; user must set a new password at next login');
});

// Team overview: only a role granted team:view_all sees the whole organisation; everyone
// else sees ONLY their own IMMEDIATE direct reports (no indirect subordinates). (L-J4)
//
// Was isOrgWideUserManager(), which INFERRED org-wide scope from holding
// userManagement edit/approve/reset_password. That silently gave any admin-ish role
// (e.g. IT Admin) the whole organisation in My Team. Org-wide team scope is now an
// explicit toggle in Roles & Access Control, so it is granted deliberately or not at all.
export const team = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const seeAll = hasOrgWideScope(req.user!.permissions as PermissionMatrix, 'team');
  const r = await svc.listMyTeam(req.user!.id, seeAll, q);
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

/** Export My Team as CSV or Excel, with the same scope the list applies. */
export const exportTeam = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const seeAll = hasOrgWideScope(req.user!.permissions as PermissionMatrix, 'team');
  const format = parseTableFormat(req.query.format);
  const table = await svc.buildMyTeamExport(req.user!.id, seeAll, q);
  await recordEvent({ action: 'EXPORT', entityType: 'User', entityId: 'team', newValue: { format, count: table.rows.length } });
  await sendTableExport(res, table, 'my-team', format, req.user!, await getOrgInfo());
});

// Training history for one team member (scoped to the caller's reports / admin).
export const teamHistory = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getTeamMemberHistory(req, req.params.userId));
});

// CR-15/16: user lifecycle aggregate + release-stage transition.
export const lifecycle = asyncHandler(async (req: Request, res: Response) => {
  if (req.params.id !== req.user!.id) await assertInUsersScope(req.user!, req.params.id);
  sendSuccess(res, await svc.getUserLifecycle(req.params.id));
});

export const setReleaseStage = asyncHandler(async (req: Request, res: Response) => {
  await assertInUsersScope(req.user!, req.params.id);
  await assertUserActionScope(req.user!, 'approve', req.params.id);
  sendSuccess(res, await svc.setReleaseStage(req.params.id, req.body.stage, req), 'Release stage updated');
});

export const bulkPreview = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw AppError.badRequest('An Excel file is required.');
  sendSuccess(res, await svc.bulkPreview(await readUploadBuffer(req.file)));
});

export const bulkCommit = asyncHandler(async (req: Request, res: Response) => {
  const rows = (req.body?.rows ?? []) as Parameters<typeof svc.bulkCommit>[0];
  if (!Array.isArray(rows) || rows.length === 0) throw AppError.badRequest('No rows to commit.');
  sendSuccess(res, await svc.bulkCommit(rows, req.user!.id, req.user!.permissions as Parameters<typeof svc.bulkCommit>[2]), 'Bulk user requests created');
});
