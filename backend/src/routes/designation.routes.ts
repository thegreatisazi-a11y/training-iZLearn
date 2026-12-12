import { Router } from 'express';
import * as c from '../controllers/designation.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requirePermissionIfActiveChanges } from '../middlewares/rbac.middleware';
import { prisma } from '../config/prisma';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { createDesignationSchema, updateDesignationSchema } from '@izlearn/shared';

const router = Router();
router.use(authenticate);

router.get('/', requirePermission('masterSetup', 'view'), c.list);
router.post('/', requirePermission('masterSetup', 'create'), validate(createDesignationSchema), c.create);
router.patch(
  '/:id',
  requirePermission('masterSetup', 'edit'), requirePermissionIfActiveChanges('masterSetup', 'archive', (id) => prisma.designationMaster.findUnique({ where: { id }, select: { isActive: true } })),
  requireReasonForChange,
  validate(updateDesignationSchema),
  c.update,
);
router.delete('/:id', requirePermission('masterSetup', 'archive'), requireReasonForChange, c.remove);

export default router;
