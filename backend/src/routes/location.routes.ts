import { Router } from 'express';
import * as c from '../controllers/location.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requirePermissionIfActiveChanges } from '../middlewares/rbac.middleware';
import { prisma } from '../config/prisma';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { createLocationSchema, updateLocationSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Locations
 *     description: Master setup — physical locations
 */
const router = Router();
router.use(authenticate);

router.get('/', requirePermission('masterSetup', 'view'), c.list);
router.get('/:id', requirePermission('masterSetup', 'view'), c.get);
router.post('/', requirePermission('masterSetup', 'create'), validate(createLocationSchema), c.create);
router.patch(
  '/:id',
  requirePermission('masterSetup', 'edit'), requirePermissionIfActiveChanges('masterSetup', 'archive', (id) => prisma.location.findUnique({ where: { id }, select: { isActive: true } })),
  requireReasonForChange,
  validate(updateLocationSchema),
  c.update,
);
router.delete('/:id', requirePermission('masterSetup', 'archive'), requireReasonForChange, c.remove);

export default router;
