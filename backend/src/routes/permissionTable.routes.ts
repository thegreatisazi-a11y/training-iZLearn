import { Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware';
import { asyncHandler, AppError } from '../utils/response';
import { hasPermission } from '../utils/permissions';
import { getOrgInfo } from '../services/systemConfig.service';
import { recordEvent } from '../services/auditTrail.service';
import { buildPermissionTable, TABLE_PERMISSIONS, type PermissionTableType } from '../services/permissionTable.service';
import { parseTableFormat, sendTableExport } from '../utils/exportTable';

const router = Router();
router.use(authenticate);

router.get('/:type', asyncHandler(async (req, res) => {
  const type = req.params.type as PermissionTableType;
  const module = TABLE_PERMISSIONS[type];
  if (!module) throw AppError.notFound('Unknown export type');
  if (!hasPermission(req.user!.permissions, module, 'export')) {
    throw AppError.forbidden(`You do not have export permission on ${module}.`);
  }
  const params: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.query)) {
    if (typeof value === 'string') params[key] = value;
  }
  const table = await buildPermissionTable(type, req.user!, params);
  const format = parseTableFormat(req.query.format);
  await recordEvent({ action: 'EXPORT', entityType: module, entityId: params.scheduleId ?? params.topicId ?? type,
    newValue: { format, rows: table.rows.length, type } });
  await sendTableExport(res, table, type, format, req.user!, await getOrgInfo());
}));

export default router;
