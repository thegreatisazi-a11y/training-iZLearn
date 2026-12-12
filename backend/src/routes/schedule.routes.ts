import { Router } from 'express';
import * as c from '../controllers/schedule.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { uploadFile } from '../middlewares/upload.middleware';
import { createScheduleSchema, updateScheduleSchema, ojtRecordSchema, offlineTrainingSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Scheduling
 *     description: Training scheduling & delivery (Module 6) — schedules, OJT, offline records
 */
const router = Router();
router.use(authenticate);

// OJT (specific routes before '/:id')
router.post('/ojt', requirePermission('scheduling', 'complete'), validate(ojtRecordSchema), c.createOjt);
router.get('/ojt/list', requirePermission('scheduling', 'view'), c.listOjt);

// Offline / classroom records
router.get('/offline/list', requirePermission('scheduling', 'view'), c.listOffline);
router.post('/offline', requirePermission('scheduling', 'complete'), validate(offlineTrainingSchema), c.createOffline);
router.post(
  '/offline/:id/attendance-sheet',
  requirePermission('scheduling', 'complete'),
  uploadFile.single('file'),
  c.uploadOfflineSheet,
);

// Schedules
router.get('/', requirePermission('scheduling', 'view'), c.list);
router.get('/:id', requirePermission('scheduling', 'view'), c.get);
router.post('/', requirePermission('scheduling', 'create'), validate(createScheduleSchema), c.create);
router.patch(
  '/:id',
  requirePermission('scheduling', 'edit'),
  requireReasonForChange,
  validate(updateScheduleSchema),
  c.update,
);
router.post('/:id/cancel', requirePermission('scheduling', 'edit'), requireReasonForChange, c.cancel);

export default router;
