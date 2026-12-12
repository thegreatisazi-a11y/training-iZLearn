import { Request, Response } from 'express';
import { readUploadBuffer } from '../middlewares/upload.middleware';
import { asyncHandler, sendSuccess, AppError } from '../utils/response';
import * as svc from '../services/attendance.service';
import { getSchedule } from '../services/schedule.service';
import { schedulingScope } from '../utils/schedulingScope';
import { requireSchedulingUsers } from '../utils/schedulingScope';
import { hasPermission } from '../utils/permissions';

/** The requester's Attendance toggles — Mark (create) and Edit are checked per row by the service. */
function rights(req: Request): svc.AttendanceRights {
  return {
    create: hasPermission(req.user!.permissions, 'attendance', 'create'),
    edit: hasPermission(req.user!.permissions, 'attendance', 'edit'),
  };
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  const scope = await schedulingScope(req.user!);
  await getSchedule(req.params.scheduleId, scope);
  sendSuccess(res, await svc.listAttendance(req.params.scheduleId, scope.all ? undefined : scope.userIds));
});

export const mark = asyncHandler(async (req, res) => {
  const input = req.body as { scheduleId: string; entries: Array<{ userId: string; status: string }> };
  // Scheduling scope: the session and every trainee must be visible to the marker.
  const scope = await schedulingScope(req.user!);
  await getSchedule(input.scheduleId, scope);
  requireSchedulingUsers(scope, input.entries.map((entry) => entry.userId));
  // Mark vs Edit is decided per row inside the service (AttendanceRights).
  sendSuccess(res, await svc.markAttendance(req.body, req.user!.id, rights(req)), 'Attendance recorded');
});

export const uploadPreview = asyncHandler(async (req, res) => {
  if (!req.file) throw AppError.badRequest('An Excel file is required.');
  const preview = await svc.previewAttendanceExcel(await readUploadBuffer(req.file));
  requireSchedulingUsers(await schedulingScope(req.user!), preview.valid.map((entry) => entry.userId));
  sendSuccess(res, preview);
});

export const uploadCommit = asyncHandler(async (req, res) => {
  if (!req.file) throw AppError.badRequest('An Excel file is required.');
  const scheduleId = req.body.scheduleId as string;
  if (!scheduleId) throw AppError.badRequest('scheduleId is required.');
  const scope = await schedulingScope(req.user!);
  await getSchedule(scheduleId, scope);
  const buffer = await readUploadBuffer(req.file);
  const preview = await svc.previewAttendanceExcel(buffer);
  requireSchedulingUsers(scope, preview.valid.map((entry) => entry.userId));
  sendSuccess(res, await svc.commitAttendanceExcel(scheduleId, buffer, req.user!.id, rights(req)), 'Attendance uploaded');
});
