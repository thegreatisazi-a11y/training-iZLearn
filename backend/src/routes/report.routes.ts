import { Router } from 'express';
import * as c from '../controllers/report.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireAnyPermission } from '../middlewares/rbac.middleware';

const router = Router();
router.use(authenticate);

router.get('/', requirePermission('reports', 'view'), c.listTypes);
router.get('/:type', requirePermission('reports', 'view'), c.get);
// Print/export permission is enforced inside the handler (print vs export).
router.post('/:type/export', requireAnyPermission('reports', ['print', 'export']), c.exportReportHandler);

export default router;
