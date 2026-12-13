import { Router } from 'express';
import * as c from '../controllers/systemConfig.controller';
import { authenticate, authenticateForPasswordChange } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange } from '../middlewares/reasonForChange.middleware';
import { bulkUpdateConfigSchema, updateNotificationSettingSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: System Config
 *     description: System configuration (Module 14) — e-signed, audited as CONFIG_CHANGE
 */
const router = Router();
// Any signed-in user (also one who must change their password first): the few non-secret
// settings the browser itself must follow — time zone, screen-lock timeout, password length.
router.get('/public', authenticateForPasswordChange, c.publicSettings);
router.use(authenticate);

router.get('/', requirePermission('systemConfig', 'view'), c.list);
router.patch(
  '/',
  requirePermission('systemConfig', 'edit'),
  requireReasonForChange,
  validate(bulkUpdateConfigSchema),
  c.update,
);
router.get('/logo', requirePermission('systemConfig', 'view'), c.logo);
router.put('/logo', requirePermission('systemConfig', 'edit'), requireReasonForChange, c.updateLogo);

// Module 10: notification & email-template settings (per-module, catalog-driven).
router.get('/notifications', requirePermission('systemConfig', 'view'), c.listNotifications);
router.patch(
  '/notifications/:type',
  requirePermission('systemConfig', 'edit'),
  requireReasonForChange,
  validate(updateNotificationSettingSchema),
  c.updateNotification,
);

export default router;
