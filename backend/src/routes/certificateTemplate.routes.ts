import { Router } from 'express';
import * as c from '../controllers/certificateTemplate.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { certificateTemplateSchema, updateCertificateTemplateSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: CertificateTemplates
 *     description: Admin certificate template manager (Module 8 extension)
 */
const router = Router();
router.use(authenticate);

// Certificate Templates are their own permission module now (split from Certificates)
// so the menu item / manager can be granted independently. Create (and duplicate) and
// edit are separate toggles.

router.get('/', requirePermission('certificateTemplates', 'view'), c.list);
router.post('/', requirePermission('certificateTemplates', 'create'), validate(certificateTemplateSchema), c.create);
router.get('/:id', requirePermission('certificateTemplates', 'view'), c.get);
router.put('/:id', requirePermission('certificateTemplates', 'edit'), validate(updateCertificateTemplateSchema), c.update);
router.delete('/:id', requirePermission('certificateTemplates', 'edit'), c.remove);
router.post('/:id/set-default', requirePermission('certificateTemplates', 'edit'), c.setDefault);
router.post('/:id/preview', requirePermission('certificateTemplates', 'view'), c.preview);
router.post('/:id/duplicate', requirePermission('certificateTemplates', 'create'), c.duplicate);

export default router;
