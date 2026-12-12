import { Request, Response } from 'express';
import { getOrgInfo } from '../services/systemConfig.service';
import { parseTableFormat, sendTableExport } from '../utils/exportTable';
import { asyncHandler, sendSuccess, sendCreated, sendPaginated, AppError } from '../utils/response';
import { paginationQuery, updateTopicStatusSchema } from '@izlearn/shared';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import { recordEvent } from '../services/auditTrail.service';
import * as svc from '../services/trainingTopic.service';
import * as historySvc from '../services/topicVersionHistory.service';
import { getCourseFormLookups } from '../services/courseLookup.service';

export const formLookups = asyncHandler(async (req: Request, res: Response) => {
  if (!hasPermission(req.user?.permissions, 'courseManagement', 'create') &&
      !hasPermission(req.user?.permissions, 'courseManagement', 'edit')) {
    throw AppError.forbidden('Create or Edit Course permission is required.');
  }
  sendSuccess(res, await getCourseFormLookups());
});

/**
 * Course authors see drafts and archived courses; everyone else only PUBLISHED (4.3).
 * "Author" = any course-changing toggle (exact — no legacy `write` inference).
 */
function canManageCourses(req: Request): boolean {
  return hasAnyPermission(req.user?.permissions, 'courseManagement', ['create', 'edit', 'clone', 'approve', 'archive']);
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const r = await svc.listTopics({ ...q, status }, canManageCourses(req));
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

/** Export the (filtered) course catalogue as CSV or Excel. Guarded by courseManagement:export. */
export const exportCsv = asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const format = parseTableFormat(req.query.format);
  const table = await svc.buildTopicsExport({ status, search }, canManageCourses(req));
  await recordEvent({
    action: 'EXPORT',
    entityType: 'TrainingTopic',
    entityId: 'catalogue',
    newValue: { status, search, format, count: table.rows.length },
  });
  await sendTableExport(res, table, 'courses', format, req.user!, await getOrgInfo());
});

export const get = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getTopic(req.params.id, canManageCourses(req)));
});

export const updateStatus = asyncHandler(async (req: Request, res: Response) => {
  const input = updateTopicStatusSchema.parse(req.body);
  // Archive, and restoring an archived course to Draft, need Archive Course. Every other
  // status change (publish, unpublish back to draft) is a publishing decision and needs
  // Publish. Editing alone never changes a course's status.
  const current = input.status === 'DRAFT' ? (await svc.getTopic(req.params.id, true)).status : null;
  const needed = input.status === 'ARCHIVED' || current === 'ARCHIVED' ? 'archive' : 'approve';
  if (!hasPermission(req.user?.permissions, 'courseManagement', needed)) {
    throw AppError.forbidden(
      needed === 'archive' ? 'Archive Course permission is required.' : 'Publish permission is required to change a course status.',
    );
  }
  sendSuccess(res, await svc.updateTopicStatus(req.params.id, input.status, req), `Course ${input.status.toLowerCase()}`);
});

export const history = asyncHandler(async (req: Request, res: Response) => {
  const q = paginationQuery.parse(req.query);
  const r = await historySvc.listVersionHistory(req.params.id, q);
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const topic = await svc.createTopic(req.body, req.user!.id);
  sendCreated(res, topic, 'Training course created');
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.updateTopic(req.params.id, req.body), 'Training course updated');
});

// G4: promote a published course's staged draft edits to the live record (e-signed).
export const publishDraftChanges = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.publishDraftChanges(req.params.id, req), 'Draft changes published');
});

// Not routed since permission catalog v2 — see reviseTopic. Kept, not deleted.
// export const revise = asyncHandler(async (req: Request, res: Response) => {
//   const topic = await svc.reviseTopic(req.params.id, req);
//   sendCreated(res, topic, 'New course version created');
// });

export const clone = asyncHandler(async (req: Request, res: Response) => {
  const topic = await svc.cloneTopic(req.params.id, req.body, req);
  sendCreated(res, topic, 'Course cloned as a new draft');
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.deactivateTopic(req.params.id), 'Training course deactivated');
});
