import { auditEntityLabel, formatAuditChangeDetails, formatAuditRecordLabel } from '@izlearn/shared';
import type { AuditTrail } from '@prisma/client';
import { formatDateTime } from '../utils/dateUtils';

type SearchRow = AuditTrail & { entityLabel: string | null };
export interface AuditSearchNames {
  user: Map<string, string>;
  department: Map<string, string>;
  location: Map<string, string>;
  role?: Map<string, string>;
  topic?: Map<string, string>;
  functionalRole?: Map<string, string>;
}

const USER_FIELDS = new Set([
  'approvedBy', 'createdBy', 'updatedBy', 'assignedBy', 'decidedBy', 'changedBy', 'identifiedBy',
  'supervisorId', 'releasedBy', 'userId', 'createdUserId', 'evaluatorId', 'trainerId', 'markedBy', 'archivedBy',
]);
/** Match the text represented by every visible audit-table column before pagination. */
export function matchesAuditSearch(row: SearchRow, search: string, names: AuditSearchNames): boolean {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) return true;
  // Legacy records intentionally retain their immutable full-name display.
  const displayedUser = row.userUsername || row.userFullName;
  const details = formatAuditChangeDetails(row, {
    formatDate: (value) => formatDateTime(value),
    resolveId: (key, id) => {
      if (USER_FIELDS.has(key) || ['actorId', 'triggeredBy', 'byUserId', 'notRequiredBy'].includes(key)) return names.user.get(id);
      if (key === 'departmentId') return names.department.get(id);
      if (key === 'locationId') return names.location.get(id);
      if (key === 'roleId' || key === 'roleIds') return names.role?.get(id);
      if (key === 'topicId' || key === 'topicIds') return names.topic?.get(id);
      if (key === 'designationId' || key === 'designationIds' || key === 'functionalRoleId') return names.functionalRole?.get(id);
      return undefined;
    },
  });
  const fields = [
    displayedUser,
    row.activeRoleName || 'Role context unavailable',
    row.action,
    row.entityType,
    auditEntityLabel(row.entityType),
    formatAuditRecordLabel(row.entityType, row.entityId, row.entityLabel),
    row.entityId,
    row.reasonForChange,
    row.ipAddress,
    details,
  ];
  return fields.some((field) => typeof field === 'string' && field.toLocaleLowerCase().includes(needle));
}
