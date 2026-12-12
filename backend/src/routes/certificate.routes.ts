import { Router } from 'express';
import * as c from '../controllers/certificate.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireAnyPermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { issueCertificateSchema } from '@izlearn/shared';
import type { PermissionAction } from '@izlearn/shared';

const router = Router();
router.use(authenticate);

router.get('/mine', c.listMine);
// R3: "Other Certificates" — team (supervisor) or org-wide (admin/coordinator). Gated on
// the dedicated view_others action; scope enforced in the service. Must precede '/:id'.
router.get('/others', requireAnyPermission('certificates', ['view_others', 'view_all']), c.listOthers);
router.get('/', requirePermission('certificates', 'view'), c.list);
router.get('/:id/download', c.download); // ownership / print-permission checked in controller
router.get('/:id', requirePermission('certificates', 'view'), c.get);
router.post('/issue', requirePermission('certificates', 'create'), validate(issueCertificateSchema), c.issue);

export default router;
