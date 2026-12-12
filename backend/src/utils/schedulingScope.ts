import type { PermissionMatrix } from '@izlearn/shared';
import { directReportIds } from './accessScope';
import { hasPermission } from './permissions';
import { AppError } from './response';

export type SchedulingScope = { all: true } | { all: false; userIds: string[] };

/** Scheduling: view means own, view_team adds direct reports, view_all adds everyone. */
export async function schedulingScope(user: { id: string; permissions: PermissionMatrix }): Promise<SchedulingScope> {
  if (hasPermission(user.permissions, 'scheduling', 'view_all')) return { all: true };
  const reports = hasPermission(user.permissions, 'scheduling', 'view_team')
    ? await directReportIds(user.id) : [];
  return { all: false, userIds: [user.id, ...reports] };
}

export function requireSchedulingUsers(scope: SchedulingScope, userIds: string[]): void {
  if (!scope.all && userIds.some((id) => !scope.userIds.includes(id))) {
    throw AppError.forbidden('This training record is outside your scheduling scope.');
  }
}
