import { Request } from 'express';
import type { ExportTable } from '../utils/exportTable';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { listOrderBy } from '../utils/listSort';
import { AppError } from '../utils/response';
import { auditedTransaction } from '../middlewares/auditTrail.middleware';
import { auditContext } from '../utils/auditContext';
import { signFromRequest } from './eSignature.service';
import { notifyTrainingAssigned } from './notification.service';
import { startOfDay, formatDateIso } from '../utils/dateUtils';
import type {
  CreateTNIInput,
  UpdateTNIInput,
  TNIDecisionInput,
  SetTniRequirementInput,
  ApplyTniMatrixInput,
  PaginationQuery,
} from '@izlearn/shared';

export async function listTNI(q: PaginationQuery & { userId?: string; status?: string }) {
  // "ARCHIVED" is a pseudo-status: it lists withdrawn/archived (soft-deleted) TNIs so
  // they can be restored. Otherwise only active (non-deleted) TNIs are shown.
  const archived = q.status === 'ARCHIVED';
  const where: Prisma.TNIWhereInput = {
    isDeleted: archived,
    ...(q.userId ? { userId: q.userId } : {}),
    ...(q.status && !archived ? { status: q.status as Prisma.EnumTNIStatusFilter['equals'] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.tNI.findMany({ where, skip: (q.page - 1) * q.pageSize, take: q.pageSize, orderBy: listOrderBy(q, ['status', 'createdAt'], 'createdAt', 'desc') }),
    prisma.tNI.count({ where }),
  ]);
  // J2: resolve user + course ids → names so the Requests list shows the user and course.
  const userIds = Array.from(new Set(rows.map((r) => r.userId).filter(Boolean)));
  const topicIds = Array.from(new Set(rows.map((r) => r.topicId).filter(Boolean)));
  const [users, topics] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [],
    topicIds.length ? prisma.trainingTopic.findMany({ where: { id: { in: topicIds } }, select: { id: true, title: true } }) : [],
  ]);
  const userName = new Map(users.map((u) => [u.id, u.fullName]));
  const topicTitle = new Map(topics.map((t) => [t.id, t.title]));
  const data = rows.map((r) => ({
    ...r,
    userFullName: userName.get(r.userId) ?? null,
    topicTitle: topicTitle.get(r.topicId) ?? null,
  }));
  return { data, total, page: q.page, pageSize: q.pageSize };
}

/**
 * Export the (filtered) TNI list as CSV. Exports every matching row, not just the page the
 * user is looking at, so the file matches the filters rather than the pagination — the same
 * approach the Courses, Users and Bundles list exports take.
 */
/** Column/row data for the TNI export — rendered as CSV or Excel by the controller. */
export async function buildTniExport(q: PaginationQuery & { userId?: string; status?: string }): Promise<ExportTable> {
  const { data } = await listTNI({ ...q, page: 1, pageSize: 100000 });
  const columns = [
    { header: 'User', key: 'user' },
    { header: 'Course', key: 'course' },
    { header: 'Justification', key: 'justification' },
    { header: 'Status', key: 'status' },
    { header: 'Identified On', key: 'identifiedOn' },
    { header: 'Approved On', key: 'approvedOn' },
  ];
  const rows = data.map((t) => ({
    user: t.userFullName ?? '',
    course: t.topicTitle ?? '',
    justification: t.justification ?? '',
    status: t.status,
    identifiedOn: formatDateIso(t.createdAt as unknown as string | null),
    approvedOn: formatDateIso(t.approvedAt as unknown as string | null),
  }));
  return { title: 'Training Needs Identification', columns, rows };
}

export async function getTNI(id: string) {
  const tni = await prisma.tNI.findFirst({ where: { id, isDeleted: false } });
  if (!tni) throw AppError.notFound('TNI not found');
  return tni;
}

/**
 * J2: create a TNI for one user across one or more courses — stored as one TNI row
 * per (user, course). Courses that already have an open (PENDING/APPROVED) TNI for the
 * user are skipped so the same need is not raised twice.
 */
export async function createTNI(input: CreateTNIInput, identifiedBy: string) {
  const topicIds = Array.from(new Set([...(input.topicIds ?? []), ...(input.topicId ? [input.topicId] : [])]));
  if (!topicIds.length) throw AppError.badRequest('Select at least one course.');

  const existing = await prisma.tNI.findMany({
    where: { userId: input.userId, topicId: { in: topicIds }, isDeleted: false, status: { in: ['PENDING', 'APPROVED'] } },
    select: { topicId: true },
  });
  const skip = new Set(existing.map((e) => e.topicId));
  const toCreate = topicIds.filter((t) => !skip.has(t));
  if (!toCreate.length) throw AppError.conflict('An open TNI already exists for the selected course(s).');

  const created = await Promise.all(
    toCreate.map((topicId) =>
      prisma.tNI.create({
        data: {
          userId: input.userId,
          topicId,
          identifiedBy,
          justification: input.justification,
          status: 'PENDING',
          createdBy: identifiedBy,
        },
      }),
    ),
  );
  return { created: created.length, skipped: skip.size, items: created };
}

/** Edit a TNI's justification (pending or approved). Rejected TNIs are closed records. */
export async function updateTNI(id: string, input: UpdateTNIInput) {
  const tni = await getTNI(id);
  if (tni.status === 'REJECTED') throw AppError.conflict('A rejected TNI cannot be edited.');
  return prisma.tNI.update({ where: { id }, data: { justification: input.justification } });
}

/**
 * Withdraw (if pending) or archive (if decided) a TNI — a soft-delete that removes it
 * from the active list while keeping the record. No hard delete.
 */
export async function archiveTNI(id: string) {
  await getTNI(id);
  return prisma.tNI.update({ where: { id }, data: { isDeleted: true } });
}

/** Restore a withdrawn/archived (soft-deleted) TNI back to the active list. */
export async function restoreTNI(id: string) {
  const tni = await prisma.tNI.findFirst({ where: { id } });
  if (!tni) throw AppError.notFound('TNI not found');
  return prisma.tNI.update({ where: { id }, data: { isDeleted: false } });
}

/**
 * Approve/reject a TNI. APPROVE is e-signed and atomically activates a
 * TNI_BASED training assignment (the mandatory TNI → Assignment workflow).
 */
export async function decideTNI(id: string, input: TNIDecisionInput, req: Request) {
  const tni = await getTNI(id);
  if (tni.status !== 'PENDING') throw AppError.conflict('This TNI has already been decided.');
  // Segregation of duties: whoever raised the TNI, and the employee it is for, cannot be
  // the one who approves or rejects it.
  if (tni.createdBy === req.user!.id || tni.identifiedBy === req.user!.id || tni.userId === req.user!.id) {
    throw AppError.forbidden('You cannot decide a TNI you raised or that is for you.');
  }

  if (input.decision === 'APPROVE') {
    const exception = await prisma.trainingAssignment.findFirst({ where: { userId: tni.userId, topicId: tni.topicId, isDeleted: false, status: 'NOT_REQUIRED' } });
    if (exception) throw AppError.conflict('This course is marked not required for the user. Restore it from My Team before approving the TNI.');
  }

  const signatureId = await signFromRequest(req, 'TNI', id, input.decision === 'APPROVE' ? 'Approved' : 'Rejected');
  auditContext.setActionOverride(input.decision === 'APPROVE' ? 'APPROVE' : 'REJECT');

  if (input.decision === 'APPROVE') {
    // An explicit due date (from the approve dialog) wins; otherwise fall back to the course's
    // default due date. A past date is dropped so the assignment never starts already-overdue.
    const topic = await prisma.trainingTopic.findUnique({ where: { id: tni.topicId }, select: { dueDate: true } });
    const rawDue = input.dueDate ?? topic?.dueDate ?? null;
    const dueDate = rawDue && rawDue >= startOfDay(new Date()) ? rawDue : null;
    const { updated } = await auditedTransaction(prisma, async (tx) => {
      const updatedTni = await tx.tNI.update({
        where: { id },
        data: { status: 'APPROVED', approvedBy: req.user!.id, approvedAt: new Date(), signatureId },
      });
      const assignment = await tx.trainingAssignment.create({
        data: {
          userId: tni.userId,
          topicId: tni.topicId,
          assignmentType: 'TNI_BASED',
          tniId: id,
          dueDate,
          assignedBy: req.user!.id,
          status: 'PENDING',
          createdBy: req.user!.id,
        },
      });
      return {
        result: { updated: updatedTni, assignment },
        audits: [
          { action: 'APPROVE', entityType: 'TNI', entityId: id },
          { action: 'CREATE', entityType: 'TrainingAssignment', entityId: assignment.id, newValue: { tniId: id } },
        ],
      };
    });
    await notifyTrainingAssigned(tni.userId, tni.topicId, input.dueDate ?? null);
    return updated;
  }

  return prisma.tNI.update({
    where: { id },
    data: { status: 'REJECTED', approvedBy: req.user!.id, approvedAt: new Date(), signatureId },
  });
}

// ---- TNI requirement matrix (CR-46 / CR-47 / CR-49) -------------------------

/** Merge a user's functional roles (primary designationId + designationIds array). */
function userFunctionalRoleIds(u: { designationId?: string | null; designationIds?: unknown }): string[] {
  const arr = Array.isArray(u.designationIds) ? (u.designationIds as string[]) : [];
  const merged = [...arr];
  if (u.designationId && !merged.includes(u.designationId)) merged.push(u.designationId);
  return merged;
}

/**
 * The functional-role × course requirement matrix: active functional roles
 * (DesignationMaster — e.g. "QA Auditor", "Analyst"), the PUBLISHED course
 * catalogue, and the saved Required / Not-Required cells. Drives functional-role-
 * based auto-assignment. NOTE: columns are FUNCTIONAL roles (job functions), not
 * RBAC login roles (SUPER_ADMIN / TRAINER / …).
 */
export async function getRequirementMatrix() {
  const [designations, topics, cells] = await Promise.all([
    prisma.designationMaster.findMany({ where: { isDeleted: false, isActive: true }, select: { id: true, displayName: true }, orderBy: { displayName: 'asc' } }),
    prisma.trainingTopic.findMany({
      where: { isDeleted: false, status: 'PUBLISHED' },
      select: { id: true, title: true, topicCode: true, topicNumber: true, trainingType: true },
      orderBy: [{ sequenceIndex: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.tniRequirement.findMany({ where: { isDeleted: false } }),
  ]);
  return {
    designations,
    topics,
    cells: cells.map((c) => ({ designationId: c.designationId, topicId: c.topicId, isRequired: c.isRequired, note: c.note })),
  };
}

/** Upsert one matrix cell (functional role × topic). */
export async function setRequirement(input: SetTniRequirementInput, createdBy: string) {
  const existing = await prisma.tniRequirement.findFirst({ where: { designationId: input.designationId, topicId: input.topicId } });
  const cell = existing
    ? await prisma.tniRequirement.update({
        where: { id: existing.id },
        data: { isRequired: input.isRequired, note: input.note ?? null, isDeleted: false },
      })
    : await prisma.tniRequirement.create({
        data: { designationId: input.designationId, topicId: input.topicId, isRequired: input.isRequired, note: input.note ?? null, createdBy },
      });
  // Task-1 (reverse sync): reflect the course's Required functional roles back into the
  // course details, so the course's Functional Role(s) always mirror the TNI matrix.
  await syncTopicDesignationsFromMatrix(input.topicId);
  return cell;
}

/** Recompute a topic's functional roles (designationIds) from its Required TNI cells. */
async function syncTopicDesignationsFromMatrix(topicId: string) {
  const topic = await prisma.trainingTopic.findFirst({ where: { id: topicId, isDeleted: false }, select: { id: true } });
  if (!topic) return;
  const required = await prisma.tniRequirement.findMany({
    where: { topicId, isDeleted: false, isRequired: true },
    select: { designationId: true },
  });
  const ids = Array.from(new Set(required.map((c) => c.designationId)));
  await prisma.trainingTopic.update({
    where: { id: topicId },
    data: { designationIds: ids as unknown as Prisma.InputJsonValue, designationId: ids[0] ?? null },
  });
}

/**
 * CR-49: materialise training assignments from the Required cells of the matrix.
 * For each Required (functional role, course) cell, every active user holding that
 * functional role (via designationId / designationIds) gets a ROLE_SPECIFIC
 * assignment for the (PUBLISHED) course — skipping anyone who already has an
 * active/completed assignment for it. Optionally scoped to a single functional role.
 */
export async function applyRequirementMatrix(input: ApplyTniMatrixInput, req: Request) {
  const assignedBy = req.user!.id;
  // Bulk assignment is a controlled action — two-component e-signature.
  await signFromRequest(req, 'TniRequirement', input.designationId ?? 'all', 'Approved');
  const cells = await prisma.tniRequirement.findMany({
    where: { isDeleted: false, isRequired: true, ...(input.designationId ? { designationId: input.designationId } : {}) },
  });
  if (!cells.length) return { created: 0 };

  const topicIds = Array.from(new Set(cells.map((c) => c.topicId)));
  const publishedTopics = await prisma.trainingTopic.findMany({
    where: { id: { in: topicIds }, isDeleted: false, status: 'PUBLISHED' },
    select: { id: true, dueDate: true },
  });
  const publishable = new Set(publishedTopics.map((t) => t.id));
  // Course-level default due date per course (applied unless the matrix specifies its own).
  const topicDueDate = new Map(publishedTopics.map((t) => [t.id, t.dueDate]));
  const today = startOfDay(new Date());

  // Resolve functional-role holders once: designationId -> Set<userId>. A user may
  // hold several functional roles (primary designationId + designationIds array).
  const activeUsers = await prisma.user.findMany({
    where: { isActive: true, isDeleted: false },
    select: { id: true, designationId: true, designationIds: true },
  });
  const holdersByDesignation = new Map<string, string[]>();
  for (const u of activeUsers) {
    for (const d of userFunctionalRoleIds(u)) {
      const list = holdersByDesignation.get(d) ?? [];
      list.push(u.id);
      holdersByDesignation.set(d, list);
    }
  }

  // L-J5: pre-fetch existing assignments once (was a findFirst per cell × holder — an
  // N+1). Key on `userId:topicId` for O(1) "already assigned?" checks in the loop below.
  const allHolderIds = Array.from(new Set([...holdersByDesignation.values()].flat()));
  const existing = new Set(
    allHolderIds.length
      ? (
          await prisma.trainingAssignment.findMany({
            where: { userId: { in: allHolderIds }, topicId: { in: topicIds }, isDeleted: false, status: { notIn: ['WAIVED'] } },
            select: { userId: true, topicId: true },
          })
        ).map((a) => `${a.userId}:${a.topicId}`)
      : [],
  );

  // CR-57: assign-later keeps matrix assignments DEFERRED until activated.
  const deferred = !!input.activateLater;
  let created = 0;
  for (const cell of cells) {
    if (!publishable.has(cell.topicId)) continue;
    const holderIds = holdersByDesignation.get(cell.designationId) ?? [];
    for (const userId of holderIds) {
      const pairKey = `${userId}:${cell.topicId}`;
      if (existing.has(pairKey)) continue; // already assigned (or added earlier this run)
      existing.add(pairKey); // guard against duplicates when a user holds several roles
      const rawDue = input.dueDate ?? topicDueDate.get(cell.topicId) ?? null;
      const a = await prisma.trainingAssignment.create({
        data: {
          userId,
          topicId: cell.topicId,
          assignmentType: 'ROLE_SPECIFIC',
          dueDate: rawDue && rawDue >= today ? rawDue : null,
          activateOn: deferred ? input.activateOn ?? null : null,
          assignedBy,
          status: deferred ? 'DEFERRED' : 'PENDING',
          createdBy: assignedBy,
        },
      });
      created++;
      if (!deferred) await notifyTrainingAssigned(a.userId, a.topicId, a.dueDate);
    }
  }
  return { created };
}
