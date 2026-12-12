import { Request, Response } from 'express';
import { asyncHandler, sendSuccess, sendCreated, sendPaginated } from '../utils/response';
import { paginationQuery } from '@izlearn/shared';
import * as svc from '../services/assignment.service';
import { requireSchedulingUsers, schedulingScope } from '../utils/schedulingScope';
import { AppError } from '../utils/response';

export const list = asyncHandler(async (req: Request, res: Response) => {
  const q = {
    ...paginationQuery.parse(req.query),
    userId: req.query.userId as string | undefined,
    topicId: req.query.topicId as string | undefined,
    status: req.query.status as string | undefined,
  };
  const scope = await schedulingScope(req.user!);
  const r = await svc.listAssignments(q, scope.all ? undefined : scope.userIds);
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const mine = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.listMyTrainings(req.user!.id));
});

export const get = asyncHandler(async (req, res) => {
  const scope = await schedulingScope(req.user!);
  sendSuccess(res, await svc.getAssignment(req.params.id, scope.all ? undefined : scope.userIds));
});
export const create = asyncHandler(async (req, res) => {
  const scope = await schedulingScope(req.user!);
  if (!scope.all && req.body.assignmentType === 'ROLE_SPECIFIC') {
    throw AppError.forbidden('Role-wide assignments require View All Scheduling.');
  }
  requireSchedulingUsers(scope, [req.body.userId, ...(req.body.userIds ?? [])].filter(Boolean));
  sendCreated(res, await svc.createAssignment(req.body, req.user!.id), 'Assignment(s) created');
});
export const update = asyncHandler(async (req, res) => {
  const scope = await schedulingScope(req.user!);
  await svc.getAssignment(req.params.id, scope.all ? undefined : scope.userIds);
  // `req` carries the e-signature a completion needs (Record Completion / Waive).
  sendSuccess(res, await svc.updateAssignment(req.params.id, req.body, req), 'Assignment updated');
});
export const waive = asyncHandler(async (req, res) => {
  const scope = await schedulingScope(req.user!);
  await svc.getAssignment(req.params.id, scope.all ? undefined : scope.userIds);
  sendSuccess(res, await svc.waiveAssignment(req.params.id, req), 'Assignment waived');
});
export const markNotRequired = asyncHandler(async (req, res) => sendSuccess(res, await svc.markNotRequired(req.params.id, req), 'Training marked not required'));
export const restoreRequired = asyncHandler(async (req, res) => sendSuccess(res, await svc.restoreRequired(req.params.id, req), 'Training requirement restored'));
export const activate = asyncHandler(async (req, res) => {
  const scope = await schedulingScope(req.user!);
  await svc.getAssignment(req.params.id, scope.all ? undefined : scope.userIds);
  sendSuccess(res, await svc.activateAssignment(req.params.id), 'Assignment activated');
});
export const supervisorDecision = asyncHandler(async (req, res) => sendSuccess(res, await svc.supervisorDecision(req.params.id, req.body, req), 'Decision recorded'));
