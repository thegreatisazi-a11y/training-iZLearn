import { Request, Response } from 'express';
import { asyncHandler, sendSuccess, sendCreated, sendPaginated } from '../utils/response';
import { paginationQuery, jdWorkflowFilterSchema, assignJDFromTemplateSchema } from '@izlearn/shared';
import * as svc from '../services/jobDescription.service';

export const list = asyncHandler(async (req: Request, res: Response) => {
  const q = {
    ...paginationQuery.parse(req.query),
    userId: req.query.userId as string | undefined,
    status: req.query.status === undefined ? undefined : jdWorkflowFilterSchema.parse(req.query.status),
  };
  const r = await svc.listJDs(q, { id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> });
  res.json({ success: true, ...r, totalPages: Math.max(1, Math.ceil(r.total / r.pageSize)) });
});

// JD-3: single-JD read is viewer-scoped (owner / direct-report supervisor / org-wide).
export const get = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.getJDForViewer(req.params.id, { id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> })),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.createJD(req.body, req.user!.id, req), 'Job description created'),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.updateJD(req.params.id, req.body, req), 'Job description updated'),
);

export const reviseFromHistory = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.reviseJDFromHistory(req.params.id, req.body, req), 'New JD revision issued'),
);
export const withdraw = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.transitionJD(req.params.id, { action: 'OBSOLETE' }, req), 'Job description withdrawn'),
);

export const transition = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.transitionJD(req.params.id, req.body, req), 'Job description updated'),
);

export const mine = asyncHandler(async (req, res) => sendSuccess(res, await svc.getMyJD(req.user!.id)));

export const mineList = asyncHandler(async (req, res) => sendSuccess(res, await svc.listMyJDs(req.user!.id)));

// Item A: the logged-in user's OWN JD version history — PREVIOUS (superseded) versions
// only. The current live version is shown in "My Job Description", not here.
export const mineHistory = asyncHandler(async (req, res) => sendSuccess(res, await svc.getEmployeeJDHistory(req.user!.id, { onlyPrevious: true })));

export const assignFunctionalRole = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.assignFunctionalRole(req.body.userId, req.body.functionalRoleId, req), 'Functional role assigned'),
);

export const assignFromTemplate = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.assignJDFromTemplate(req.body, req), 'Job description assigned'),
);

export const acknowledge = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.acknowledgeJD(req.params.id, req.body, req), 'Job description acknowledged'),
);

export const fromTemplate = asyncHandler(async (req, res) => {
  const { userId, departmentId, roleId } = req.body;
  sendCreated(res, await svc.createFromTemplate(userId, departmentId, roleId, req.user!.id, req), 'Job description prepared from template');
});

// JD-4: history is viewer-scoped (was unscoped — any reader could pull any user's history).
export const history = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.getEmployeeJDHistoryForViewer(req.params.userId, { id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> })),
);

// Supervisor/owner/admin view of a user's JDs (gated in the service), mirroring CV.
export const userJDs = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.getUserJDsForViewer(req.params.userId, { id: req.user!.id, permissions: req.user!.permissions as Record<string, Record<string, boolean>> })),
);

export const getTemplate = asyncHandler(async (req, res) => sendSuccess(res, await svc.getTemplate(req.params.id)));
export const templateHistory = asyncHandler(async (req, res) => sendSuccess(res, await svc.getTemplateHistory(req.params.id)));
export const formLookups = asyncHandler(async (req, res) => sendSuccess(res, await svc.jdFormLookups(req)));
export const assignmentCheck = asyncHandler(async (req, res) => {
  const q = assignJDFromTemplateSchema.pick({ userId: true, templateId: true }).parse(req.query);
  sendSuccess(res, await svc.checkExistingJDAssignment(q.userId, q.templateId, req));
});

export const listTemplates = asyncHandler(async (req, res) => {
  const r = await svc.listTemplates(paginationQuery.parse(req.query));
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const createTemplate = asyncHandler(async (req, res) =>
  sendCreated(res, await svc.createTemplate(req.body, req.user!.id), 'Template created'),
);

export const updateTemplate = asyncHandler(async (req, res) =>
  sendSuccess(res, await svc.updateTemplate(req.params.id, req.body, req), 'Template updated'),
);
