import { Router } from 'express';
import * as c from '../controllers/trainingTypeMaster.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requirePermissionIfActiveChanges } from '../middlewares/rbac.middleware';
import { prisma } from '../config/prisma';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { createTrainingTypeMasterSchema, updateTrainingTypeMasterSchema } from '@izlearn/shared';

const router = Router();
router.use(authenticate);

router.get('/', requirePermission('masterSetup', 'view'), c.list);
router.post('/', requirePermission('masterSetup', 'create'), validate(createTrainingTypeMasterSchema), c.create);
// CR-45: updates require both schema validation and a reason for change (21 CFR Part 11).
router.patch(
  '/:id',
  requirePermission('masterSetup', 'edit'), requirePermissionIfActiveChanges('masterSetup', 'archive', (id) => prisma.trainingTypeMaster.findUnique({ where: { id }, select: { isActive: true } })),
  requireReasonForChange,
  validate(updateTrainingTypeMasterSchema),
  c.update,
);
// 7.3: removal requires a reason for change.
router.delete('/:id', requirePermission('masterSetup', 'archive'), requireReasonForChange, c.remove);

export default router;
