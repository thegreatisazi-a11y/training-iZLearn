import { Router } from 'express';
import * as c from '../controllers/department.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requirePermissionIfActiveChanges } from '../middlewares/rbac.middleware';
import { prisma } from '../config/prisma';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { createDepartmentSchema, updateDepartmentSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Departments
 *     description: Master setup — departments (belong to a location)
 */
const router = Router();
router.use(authenticate);

router.get('/', requirePermission('masterSetup', 'view'), c.list);
router.get('/:id', requirePermission('masterSetup', 'view'), c.get);
router.post('/', requirePermission('masterSetup', 'create'), validate(createDepartmentSchema), c.create);
router.patch(
  '/:id',
  requirePermission('masterSetup', 'edit'), requirePermissionIfActiveChanges('masterSetup', 'archive', (id) => prisma.department.findUnique({ where: { id }, select: { isActive: true } })),
  requireReasonForChange,
  validate(updateDepartmentSchema),
  c.update,
);
router.delete('/:id', requirePermission('masterSetup', 'archive'), requireReasonForChange, c.remove);

export default router;
