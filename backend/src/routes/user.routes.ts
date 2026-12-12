import { Router } from 'express';
import * as c from '../controllers/user.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireExactPermission, requireAnyPermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { uploadExcel } from '../middlewares/upload.middleware';
import { createUserSchema, updateUserSchema, changeUserRolesSchema, setReleaseStageSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Users
 *     description: User management (Module 2) — creation-request approval workflow, roles, lifecycle
 */
const router = Router();
router.use(authenticate);

// Users
router.get('/', requirePermission('userManagement', 'view'), c.list);
// CR-12: export the (filtered) users list. Must precede '/:id' so it is not captured as an id.
router.get('/export', requirePermission('userManagement', 'export'), c.exportUsers);
// Item F: the user's OWN full profile — self-scoped (any authenticated user). Must
// precede '/:id' so 'me' is not captured as a user id.
router.get('/me', c.myProfile);

// Team overview — gated on the team module (CR: per-action team RBAC) and still
// supervisor-scoped server-side (a supervisor sees only their own reports; admin sees all).
router.get('/team', requirePermission('team', 'view'), c.team);
router.get('/team/export', requirePermission('team', 'export'), c.exportTeam);
router.get('/team/:userId/history', requirePermission('team', 'view'), c.teamHistory);

// Creation requests (specific routes before '/:id'). The User Requests QUEUE (list +
// approve/reject) is now its own permission module, split from Users. Raising a request
// is gated on the EXACT userManagement:create flag so the "Create / New User Request"
// toggle in Roles & Access Control controls it independently (using the derived `write`
// would let edit/assign/etc. implicitly re-enable it).
router.get('/requests', requirePermission('userRequests', 'view'), c.listRequests);
router.get('/requests/:id', requirePermission('userRequests', 'view'), c.getRequest);
router.post(
  '/requests',
  requireExactPermission('userManagement', 'create'),
  validate(createUserSchema),
  c.createRequest,
);
// Item D: raising a request from "My Team" (Add Team Member) is gated on its OWN
// permission (team:create), independent of the Users module's create. Same underlying
// request flow — the supervisorId is supplied in the body so the new user is linked.
router.post(
  '/team-member',
  requireExactPermission('team', 'create'),
  validate(createUserSchema),
  c.createRequest,
);
// S5: edit / deactivate a team member from My Team. Gated on team:edit / team:deactivate;
// the controller enforces the hierarchy (supervisor → direct reports only; admin/
// coordinator → anyone). The underlying update/deactivate is still e-signed. These
// literal '/team-member/...' paths never collide with '/:id' (single-segment).
router.get('/team-member/:id', requireExactPermission('team', 'edit'), c.getTeamMember);
router.patch(
  '/team-member/:id',
  requireExactPermission('team', 'edit'),
  requireReasonForChange,
  validate(updateUserSchema),
  c.updateTeamMember,
);
router.post(
  '/team-member/:id/deactivate',
  requireExactPermission('team', 'deactivate'),
  requireReasonForChange,
  c.deactivateTeamMember,
);
router.post('/requests/:id/decision-check', requirePermission('userRequests', 'approve'), c.checkRequestDecision);
router.post(
  '/requests/:id/decision',
  requirePermission('userRequests', 'approve'),
  // L-A4: approving/rejecting a request is a controlled action — require a reason for
  // change (recorded in the audit trail), consistent with the other user-mutation routes.
  requireReasonForChange,
  c.decideRequest,
);

// Bulk upload — gated on the dedicated 'bulk_upload' action so the Roles & Access
// Control toggle actually controls it (seed back-fills it for roles that previously
// could bulk-upload via write, so no one loses existing access).
router.post(
  '/bulk/preview',
  requireExactPermission('userManagement', 'bulk_upload'),
  uploadExcel.single('file'),
  c.bulkPreview,
);
router.post('/bulk/commit', requireExactPermission('userManagement', 'bulk_upload'), c.bulkCommit);

// Single user
router.get('/:id', requirePermission('userManagement', 'view'), c.get);
router.patch(
  '/:id',
  requireAnyPermission('userManagement', ['edit', 'assign']),
  requireReasonForChange,
  validate(updateUserSchema),
  c.update,
);
router.post(
  '/:id/roles',
  requirePermission('userManagement', 'approve'),
  requireReasonForChange,
  validate(changeUserRolesSchema),
  c.changeRoles,
);
router.post(
  '/:id/activate',
  requirePermission('userManagement', 'approve'),
  requireReasonForChange,
  c.activate,
);
router.post(
  '/:id/deactivate',
  requirePermission('userManagement', 'approve'),
  requireReasonForChange,
  c.deactivate,
);
// Reset password — two toggles reach this route, each with its own scope, so the check is
// in the service (user.service.resetPassword): Users → Reset Password within the Users
// scope, or My Team → Reset Team Password within the My Team scope. Nothing else grants
// it. Resetting a built-in administrator additionally needs the built-in administrator
// role active.
router.post(
  '/:id/reset-password',
  requireReasonForChange,
  c.resetPassword,
);

// CR-15/16: user lifecycle aggregate (read) + release-stage transition (approve + e-sign).
router.get('/:id/lifecycle', requirePermission('userManagement', 'view'), c.lifecycle);
router.post(
  '/:id/release-stage',
  requirePermission('userManagement', 'approve'),
  requireReasonForChange,
  validate(setReleaseStageSchema),
  c.setReleaseStage,
);

export default router;
