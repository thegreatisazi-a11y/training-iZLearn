import { auditEntityLabel } from './auditLabels';

/** Presentation only: audit snapshots retain their original identifiers unchanged. */
export interface AuditDisplayEntry {
  action: string;
  entityType: string;
  oldValue?: unknown;
  newValue?: unknown;
}

export interface AuditDisplayOptions {
  resolveId?: (field: string, id: string) => string | undefined;
  formatDate?: (value: string) => string;
  maxChanges?: number;
}

const EMPTY = 'Not set';
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const OBJECT_ID = /\b[0-9a-f]{24}\b/gi;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const IGNORE = new Set(['id', 'createdAt', 'updatedAt', 'lastLoginAt', 'passwordChangedAt']);
const REDACT = new Set(['passwordHash', 'signaturePasswordHash', 'refreshToken', 'password', 'signaturePassword']);
const HOUSEKEEPING = ['lastLoginAt', 'failedLoginAttempts', 'lockedUntil', 'passwordChangedAt'];
const LABELS: Record<string, string> = {
  fullName: 'Full Name', isActive: 'Active', isDeleted: 'Deleted', status: 'Status',
  roleIds: 'Roles', roleId: 'Role', designationIds: 'Functional Roles', designationId: 'Functional Role',
  topicId: 'Course', topicIds: 'Courses', userId: 'User', userIds: 'Users',
  scheduleId: 'Schedule', bundleId: 'Course Bundle', signatureId: 'Electronic Signature',
  notRequiredReason: 'Not Required Reason', notRequiredBy: 'Marked Not Required By',
  notRequiredAt: 'Marked Not Required At', roleName: 'Role Name', topicNumber: 'Course Number',
  sopNumber: 'SOP Number', originalFileName: 'Original File Name',
  passingScorePercent: 'Passing Score (%)', maxAttempts: 'Max Attempts',
  durationMinutes: 'Duration (min)', assessmentTimeMinutes: 'Assessment Time (min)',
  requiresAssessment: 'Requires Assessment', dueDate: 'Due Date',
  refresherDueDate: 'Refresher Due', effectiveDate: 'Effective Date', reviewDate: 'Review Date',
  supervisorId: 'Reporting Manager', departmentId: 'Department', locationId: 'Location',
  userType: 'User Type',
};
const ACTIONS: Record<string, string> = {
  LOGIN: 'Signed in', LOGOUT: 'Signed out', LOGIN_FAILED: 'Sign-in failed',
  SESSION_LOCKED: 'Session locked (inactivity)', SESSION_TERMINATED: 'Session terminated',
  FILE_DOWNLOAD: 'File downloaded', FILE_UPLOAD: 'File uploaded', PRINT: 'Printed', EXPORT: 'Exported',
  ESIGN: 'Electronic signature applied', ACKNOWLEDGE: 'Acknowledged', ACCESS_DENIED: 'Access denied',
  RATE_LIMITED: 'Rate limited', BACKUP_TRIGGERED: 'Backup triggered',
  CERTIFICATE_GENERATED: 'Certificate generated', PERMISSION_CHANGE: 'Permissions changed',
  CONFIG_CHANGE: 'Configuration changed', AUTO_DEACTIVATED_AD_SYNC: 'Auto-deactivated (AD sync)',
  ASSESSMENT_SUBMITTED: 'Assessment submitted',
};

export function auditFieldLabel(key: string): string {
  return LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ Ids?$/, '');
}

function scrubOpaqueIds(value: string): string {
  return value.replace(UUID, 'unavailable reference').replace(OBJECT_ID, 'unavailable reference');
}

function isOpaqueId(value: string): boolean {
  return /^(?:[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{24})$/i.test(value);
}

function isReferenceField(key: string): boolean {
  return /(?:Id|Ids|By)$/.test(key) && key !== 'employeeId';
}

export function auditDisplayValue(value: unknown, key: string, options: AuditDisplayOptions = {}, depth = 0): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  if (key === 'signatureId') return 'Recorded';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    if (key === 'status') return value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    if (ISO_DATE.test(value)) return options.formatDate?.(value) ?? value.replace('T', ' ').replace(/(?:\.\d+)?Z$/, ' UTC');
    if (isReferenceField(key) && value === 'SYSTEM') return 'System';
    if (isReferenceField(key) || isOpaqueId(value)) {
      const name = options.resolveId?.(key, value);
      return name ? scrubOpaqueIds(name) : `${auditFieldLabel(key)} unavailable`;
    }
    const display = scrubOpaqueIds(value);
    return display.length > 160 ? `${display.slice(0, 157)}…` : display;
  }
  if (Array.isArray(value)) {
    if (!value.length) return 'None';
    const singular = key.endsWith('Ids') ? `${key.slice(0, -1)}` : key;
    const shown = value.slice(0, 8).map((item) => auditDisplayValue(item, singular, options, depth + 1));
    return shown.join(', ') + (value.length > 8 ? ` (+${value.length - 8} more)` : '');
  }
  if (typeof value === 'object') {
    if (depth >= 3) return 'Structured details';
    const entries = Object.entries(value as Record<string, unknown>).filter(([field]) => !IGNORE.has(field) && !REDACT.has(field));
    if (!entries.length) return 'No details';
    const shown = entries.slice(0, 8).map(([field, item]) => `${auditFieldLabel(field)}: ${auditDisplayValue(item, field, options, depth + 1)}`);
    return shown.join(', ') + (entries.length > 8 ? ` (+${entries.length - 8} more)` : '');
  }
  return scrubOpaqueIds(String(value));
}

/** Legacy training exceptions saved a full before-snapshot and only a small after-patch. */
function legacyExceptionPatch(entry: AuditDisplayEntry, before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  return entry.action === 'UPDATE' && entry.entityType === 'TrainingAssignment' &&
    (after.status === 'NOT_REQUIRED' || (before.status === 'NOT_REQUIRED' && after.status === 'PENDING')) &&
    Object.keys(after).every((key) => key === 'status' || key === 'notRequiredReason');
}

export function formatAuditChangeDetails(entry: AuditDisplayEntry, options: AuditDisplayOptions = {}): string {
  if (entry.action === 'CREATE') return 'Record created';
  if (entry.action === 'SOFT_DELETE') return 'Record removed (soft-delete)';
  const before = entry.oldValue;
  const after = entry.newValue;
  const limit = options.maxChanges ?? 8;
  if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
    const oldRow = before as Record<string, unknown>;
    const newRow = after as Record<string, unknown>;
    const keys = legacyExceptionPatch(entry, oldRow, newRow)
      ? Object.keys(newRow)
      : [...new Set([...Object.keys(oldRow), ...Object.keys(newRow)])];
    const changes = keys
      .filter((key) => !IGNORE.has(key) && !REDACT.has(key) && JSON.stringify(oldRow[key]) !== JSON.stringify(newRow[key]))
      .map((key) => `${auditFieldLabel(key)}: ${auditDisplayValue(oldRow[key], key, options)} → ${auditDisplayValue(newRow[key], key, options)}`);
    if (changes.length) return changes.slice(0, limit).join('; ') + (changes.length > limit ? ` (+${changes.length - limit} more)` : '');
    return HOUSEKEEPING.some((key) => JSON.stringify(oldRow[key]) !== JSON.stringify(newRow[key]))
      ? 'Sign-in / account activity (no data fields changed)' : 'No data fields changed';
  }
  if (after && typeof after === 'object' && !Array.isArray(after)) {
    const entries = Object.entries(after as Record<string, unknown>).filter(([key]) => !IGNORE.has(key) && !REDACT.has(key));
    if (entries.length) return entries.slice(0, limit).map(([key, value]) => `${auditFieldLabel(key)}: ${auditDisplayValue(value, key, options)}`).join('; ')
      + (entries.length > limit ? ` (+${entries.length - limit} more)` : '');
  }
  return ACTIONS[entry.action] ?? 'Action recorded';
}

export function formatAuditRecordLabel(entityType: string, entityId: string | null, label?: string | null): string {
  if (label && !isOpaqueId(label)) return scrubOpaqueIds(label);
  if (!entityId) return '—';
  if (isOpaqueId(entityId)) return `${auditEntityLabel(entityType)} record unavailable`;
  return scrubOpaqueIds(entityId.replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
}
