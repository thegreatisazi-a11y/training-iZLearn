import { Router } from 'express';
import * as c from '../controllers/role.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { prisma } from '../config/prisma';
import { requirePermission, requirePermissionIfActiveChanges } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange, captureReasonIfPresent } from '../middlewares/reasonForChange.middleware';
import { createRoleSchema, updateRoleSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Roles
 *     description: Role management (Module 3) — RBAC roles & permission matrix
 */
const router = Router();
router.use(authenticate);

router.get('/', requirePermission('roleManagement', 'view'), c.list);
router.get('/export', requirePermission('roleManagement', 'export'), c.exportRoles);
router.get('/:id/export', requirePermission('roleManagement', 'export'), c.exportPermissions);
router.get('/:id', requirePermission('roleManagement', 'view'), c.get);
// L-A3: capture a reason-for-change when provided (a new role has no prior value, so it
// isn't mandatory) — records it in the audit trail like the edit/delete paths.
router.post('/', requirePermission('roleManagement', 'create'), captureReasonIfPresent, validate(createRoleSchema), c.create);
router.patch(
  '/:id',
  requirePermission('roleManagement', 'edit'),
  // Set Active / Set Inactive is the Archive toggle, even though it travels on this PATCH.
  requirePermissionIfActiveChanges('roleManagement', 'archive', (id) => prisma.role.findUnique({ where: { id }, select: { isActive: true } })),
  requireReasonForChange,
  validate(updateRoleSchema),
  c.update,
);
// Save as Default / Restore Default (Roles & Access Control → Edit dialog). Both change
// the role's governed configuration, so both need Edit Role, a reason and an e-signature.
router.post('/:id/save-default', requirePermission('roleManagement', 'edit'), requireReasonForChange, c.saveDefault);
router.post('/:id/restore-default', requirePermission('roleManagement', 'edit'), requireReasonForChange, c.restoreDefault);
router.delete('/:id', requirePermission('roleManagement', 'archive'), requireReasonForChange, c.remove);

export default router;
