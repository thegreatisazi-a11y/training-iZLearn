import { Router } from 'express';
import * as c from '../controllers/attendance.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireAnyPermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { uploadExcel } from '../middlewares/upload.middleware';
import { markAttendanceSchema } from '@izlearn/shared';

const router = Router();
router.use(authenticate);

router.get('/schedule/:scheduleId', requirePermission('attendance', 'view'), c.list);
router.post('/', requireAnyPermission('attendance', ['create', 'edit']), validate(markAttendanceSchema), c.mark);
router.post('/upload/preview', requirePermission('attendance', 'create'), uploadExcel.single('file'), c.uploadPreview);
router.post('/upload/commit', requirePermission('attendance', 'create'), uploadExcel.single('file'), c.uploadCommit);

export default router;
