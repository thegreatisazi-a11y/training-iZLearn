import { Request, Response } from 'express';
import { asyncHandler, sendSuccess, sendCreated, sendPaginated, AppError } from '../utils/response';
import { paginationQuery } from '@izlearn/shared';
import { toEndBound } from '../utils/dateUtils';
import * as svc from '../services/schedule.service';
import { requireSchedulingUsers, schedulingScope } from '../utils/schedulingScope';
import { hasPermission } from '../utils/permissions';
import { prisma } from '../config/prisma';

async function requireScheduleWriteScope(id: string, user: NonNullable<Request['user']>) {
  const scope = await schedulingScope(user);
  await svc.getSchedule(id, scope);
  const assignments = await prisma.trainingAssignment.findMany({
    where: { scheduleId: id, isDeleted: false }, select: { userId: true },
  });
  requireSchedulingUsers(scope, assignments.map((assignment) => assignment.userId));
}
import { signFromRequest } from '../services/eSignature.service';

export const list = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const r = await svc.listSchedules(q, {
    topicId: req.query.topicId as string | undefined,
    status: req.query.status as string | undefined,
    from: req.query.from ? new Date(req.query.from as string) : undefined,
    to: req.query.to ? toEndBound(req.query.to as string) : undefined,
    scope: await schedulingScope(req.user!),
  });
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const get = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getSchedule(req.params.id, await schedulingScope(req.user!)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  if (req.body.traineeIds?.length && !hasPermission(req.user?.permissions, 'scheduling', 'assign')) {
    throw AppError.forbidden('Assign Trainees permission is required to add participants.');
  }
  requireSchedulingUsers(await schedulingScope(req.user!), req.body.traineeIds ?? []);
  const s = await svc.createSchedule(req.body, req.user!.id);
  sendCreated(res, s, 'Training scheduled');
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  await requireScheduleWriteScope(req.params.id, req.user!);
  const s = await svc.updateSchedule(req.params.id, req.body);
  sendSuccess(res, s, 'Schedule updated');
});

export const cancel = asyncHandler(async (req: Request, res: Response) => {
  await requireScheduleWriteScope(req.params.id, req.user!);
  const s = await svc.cancelSchedule(req.params.id);
  sendSuccess(res, s, 'Schedule cancelled');
});

// ---- OJT --------------------------------------------------------------------

// An OJT or offline record marks the trainees' training COMPLETED, so recording one is a
// signed act ("Record Completion / Waive" — scheduling:complete — on the route), like
// marking an assignment completed directly. The signature is verified before anything is
// written.
export const createOjt = asyncHandler(async (req: Request, res: Response) => {
  requireSchedulingUsers(await schedulingScope(req.user!), [req.body.userId]);
  await signFromRequest(req, 'OjtRecord', 'new', 'Performed');
  const r = await svc.createOjtRecord(req.body, req.user!.id);
  sendCreated(res, r, 'OJT record created');
});

export const listOjt = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const r = await svc.listOjtRecords(q, {
    topicId: req.query.topicId as string | undefined,
    userId: req.query.userId as string | undefined,
    scope: await schedulingScope(req.user!),
  });
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

// ---- Offline ----------------------------------------------------------------

export const createOffline = asyncHandler(async (req: Request, res: Response) => {
  requireSchedulingUsers(await schedulingScope(req.user!), req.body.traineeIds ?? []);
  await signFromRequest(req, 'OfflineTrainingRecord', 'new', 'Performed');
  const r = await svc.createOfflineTraining(req.body, req.user!.id);
  sendCreated(res, r, 'Offline training record created');
});

export const listOffline = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const r = await svc.listOfflineRecords(q, {
    topicId: req.query.topicId as string | undefined,
    scope: await schedulingScope(req.user!),
  });
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const uploadOfflineSheet = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw AppError.badRequest('An attendance-sheet file is required.');
  const record = await prisma.offlineTrainingRecord.findFirst({
    where: { id: req.params.id, isDeleted: false }, select: { traineeIds: true },
  });
  if (!record) throw AppError.notFound('Offline training record not found');
  requireSchedulingUsers(await schedulingScope(req.user!), Array.isArray(record.traineeIds)
    ? record.traineeIds.filter((id): id is string => typeof id === 'string') : []);
  const r = await svc.attachOfflineAttendanceSheet(req.params.id, req.file);
  sendSuccess(res, r, 'Attendance sheet attached');
});
