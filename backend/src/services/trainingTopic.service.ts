import { Request } from 'express';
import type { ExportTable } from '../utils/exportTable';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { listOrderBy } from '../utils/listSort';
import { AppError } from '../utils/response';
import { auditContext } from '../utils/auditContext';
import { generateTopicCode } from '../utils/certificateNumber';
import { generateStoredName } from '../utils/fileUtils';
import { startOfDay, formatDateIso } from '../utils/dateUtils';
import * as storage from './storage.service';
import { recordSignature, signFromRequest, verifyRequestSignature } from './eSignature.service';
import { auditedTransaction, sanitizeForAudit, type AuditEntryInput } from '../middlewares/auditTrail.middleware';
import { snapshotVersion } from './topicVersionHistory.service';
import { notifyCourseRevised, notifyTrainingAssigned } from './notification.service';
import { carryNotRequiredAssignmentsToRevision } from './assignment.service';
import { trainingType as legacyTrainingType } from '@izlearn/shared';
import type {
  CreateTopicInput,
  UpdateTopicInput,
  TopicStatus,
  PaginationQuery,
} from '@izlearn/shared';

/**
 * Training courses (Module 4) — the versioned definition of a training course.
 *
 *  - soft-delete only; reads filter isDeleted and default to active-only.
 *  - topicCode is generated once on creation and is PERMANENTLY locked — it is
 *    never accepted by any update path.
 *  - passingScorePercent is a controlled value. On a PUBLISHED course every edit
 *    (including the passing score) is staged into draftMeta and only goes live via the
 *    e-signed publishDraftChanges; while DRAFT it is editable as normal authoring, before
 *    the e-signed publish. (TOPIC-2: the old "dedicated e-signed endpoint" was never wired
 *    — the staged-publish path is the actual control.)
 *  - a "revision" creates a NEW course row (currentVersion + 1) linked to the
 *    original via parentTopicId, and supersedes the prior version's materials.
 *  - plain CRUD writes are captured by the Prisma audit middleware automatically.
 */
export async function listTopics(q: PaginationQuery & { status?: string }, canManage = true) {
  // Status visibility (managers):
  //   ARCHIVED → the Archived / Obsolete history view (read-only).
  //   ALL      → every course regardless of status/active flag.
  //   default  → the active catalogue: active AND not archived/obsolete.
  // Trainees always see only the active, PUBLISHED catalogue.
  let statusWhere: Prisma.TrainingTopicWhereInput = {};
  if (!canManage) {
    statusWhere = { isActive: true, status: 'PUBLISHED' };
  } else if (q.status === 'ARCHIVED') {
    statusWhere = { status: 'ARCHIVED' };
  } else if (q.status === 'ALL') {
    statusWhere = {};
  } else {
    statusWhere = { isActive: true, status: { not: 'ARCHIVED' } };
  }
  const where: Prisma.TrainingTopicWhereInput = {
    isDeleted: false,
    ...statusWhere,
    ...(q.search
      ? {
          OR: [
            { title: { contains: q.search, mode: 'insensitive' } },
            { topicCode: { contains: q.search, mode: 'insensitive' } },
            { topicNumber: { contains: q.search, mode: 'insensitive' } },
            { sopNumber: { contains: q.search, mode: 'insensitive' } },
            { description: { contains: q.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [data, total] = await Promise.all([
    prisma.trainingTopic.findMany({
      where,
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      orderBy: listOrderBy(q, ['topicNumber', 'title', 'trainingType', 'durationMinutes', 'currentVersion', 'status'], 'createdAt', 'desc'),
    }),
    prisma.trainingTopic.count({ where }),
  ]);
  return { data, total, page: q.page, pageSize: q.pageSize };
}

/** Build a CSV export of the (filtered) topic catalogue. */
/**
 * Column/row data for the course-catalogue export, format-agnostic so the controller can
 * render it as CSV or Excel from one definition (they used to drift).
 */
export async function buildTopicsExport(
  filter: { status?: string; search?: string },
  canManage = true,
): Promise<ExportTable> {
  // Reuse the same visibility rules as the list (large page so we get everything).
  const { data } = await listTopics(
    { page: 1, pageSize: 100000, sortBy: 'createdAt', sortDir: 'desc', search: filter.search, status: filter.status } as PaginationQuery & { status?: string },
    canManage,
  );
  const columns = [
    { header: 'Course No.', key: 'courseNo' },
    { header: 'Title', key: 'title' },
    { header: 'Type', key: 'type' },
    { header: 'Duration (min)', key: 'duration' },
    { header: 'Pass %', key: 'passPercent' },
    { header: 'Max Attempts', key: 'maxAttempts' },
    { header: 'Version', key: 'version' },
    { header: 'Status', key: 'status' },
    { header: 'Effective Date', key: 'effectiveDate' },
    { header: 'Review Date', key: 'reviewDate' },
  ];
  const rows = data.map((t) => ({
    courseNo: t.topicNumber || t.topicCode,
    title: t.title,
    type: t.trainingType,
    duration: t.durationMinutes,
    // A reading course stores an unused pass mark / attempt limit; export them as blank so the
    // file matches the on-screen table instead of implying "0% to pass, 1 attempt".
    passPercent: t.requiresAssessment === false ? '' : t.passingScorePercent,
    maxAttempts: t.requiresAssessment === false ? '' : t.maxAttempts,
    version: `v${t.currentVersion}`,
    status: t.status,
    effectiveDate: formatDateIso(t.effectiveDate),
    reviewDate: formatDateIso(t.reviewDate),
  }));
  return { title: 'Training Courses', columns, rows };
}

export async function getTopic(id: string, canManage = true) {
  const topic = await prisma.trainingTopic.findFirst({ where: { id, isDeleted: false } });
  if (!topic) throw AppError.notFound('Training course not found');
  // 4.3: a trainee may not open a DRAFT/ARCHIVED course by id.
  if (!canManage && topic.status !== 'PUBLISHED') throw AppError.notFound('Training course not found');
  const [materials, questionCount] = await Promise.all([
    prisma.trainingMaterial.findMany({
      // Trainees only ever see the current, non-staged, non-obsolete files.
      where: {
        topicId: id,
        isDeleted: false,
        ...(canManage ? {} : { isCurrentVersion: true, isObsolete: false, isStaged: false }),
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.question.count({ where: { topicId: id, isDeleted: false } }),
  ]);
  return { ...topic, materials, questionCount };
}

/**
 * Task-1: keep the TNI requirement matrix in sync with a course's selected Functional
 * Roles. Each selected functional role (designationId) becomes a REQUIRED cell for this
 * course; roles no longer selected are marked Not-Required. Idempotent — safe to re-run.
 * Does NOT write back to the course, so it never loops with the reverse (TNI → course) sync.
 */
// Inside a transaction (`db` = a transaction client) the audit middleware is suspended, so
// the caller passes `audits` and writes those rows in the same transaction.
export async function syncTniRequirementsFromTopic(
  topicId: string,
  designationIds: unknown,
  createdBy: string,
  db: Prisma.TransactionClient = prisma,
  audits?: AuditEntryInput[],
) {
  const ids = Array.from(
    new Set((Array.isArray(designationIds) ? designationIds : []).filter((d): d is string => typeof d === 'string' && !!d)),
  );
  for (const designationId of ids) {
    const existing = await db.tniRequirement.findFirst({ where: { designationId, topicId } });
    if (existing) {
      if (!existing.isRequired || existing.isDeleted) {
        const updated = await db.tniRequirement.update({ where: { id: existing.id }, data: { isRequired: true, isDeleted: false } });
        audits?.push({ action: 'UPDATE', entityType: 'TniRequirement', entityId: updated.id, oldValue: sanitizeForAudit(existing), newValue: sanitizeForAudit(updated) });
      }
    } else {
      const created = await db.tniRequirement.create({ data: { designationId, topicId, isRequired: true, createdBy } });
      audits?.push({ action: 'CREATE', entityType: 'TniRequirement', entityId: created.id, newValue: sanitizeForAudit(created) });
    }
  }
  // Roles previously required for this course but no longer selected → Not Required.
  const stale = { topicId, isDeleted: false, isRequired: true, designationId: { notIn: ids } };
  const changed = audits ? await db.tniRequirement.findMany({ where: stale, select: { id: true } }) : [];
  await db.tniRequirement.updateMany({ where: stale, data: { isRequired: false } });
  if (audits && changed.length) {
    audits.push({ action: 'UPDATE', entityType: 'TniRequirement', entityId: null, newValue: { isRequired: false, recordIds: changed.map((r) => r.id) } });
  }
}

/**
 * A course's training types are no longer a closed enum — every ACTIVE row of the
 * Training Type master is selectable, built-in or custom (added in Master Setup). This
 * check replaces the guarantee the Prisma enum used to give: a code must be an active
 * master type, or one of the legacy enum values so that courses created before the
 * master existed (e.g. WORKSHOP, E_LEARNING) still save when edited.
 */
async function assertTrainingTypesAllowed(codes: (string | undefined)[]) {
  const wanted = Array.from(new Set(codes.filter((c): c is string => !!c)));
  if (!wanted.length) return;
  const active = await prisma.trainingTypeMaster.findMany({
    where: { code: { in: wanted }, isActive: true, isDeleted: false },
    select: { code: true },
  });
  const allowed = new Set<string>([...active.map((t) => t.code), ...legacyTrainingType.options]);
  const rejected = wanted.filter((c) => !allowed.has(c));
  if (rejected.length) {
    throw AppError.badRequest(
      `Unknown or inactive training type: ${rejected.join(', ')}. Only active training types can be used.`,
    );
  }
}

// Compliance guard: an assessment course must have at least one question before it can go
// live, so a learner is never shown an empty test. Publishing is blocked until questions are
// added (or the course is switched to reading-only). Shared by every publish path.
const NO_QUESTIONS_TO_PUBLISH_MSG =
  'This course requires an assessment but has no questions. Add at least one question, or turn off "Requires assessment" to publish it as a reading-only course.';

// Companion guard: a reading-only course IS its material, so it must carry at least one live
// document before it can go live — otherwise a learner is asked to confirm they have "read &
// understood" content that does not exist.
const NO_MATERIAL_TO_PUBLISH_MSG =
  'This is a reading-only course but has no training document attached. Upload or attach at least one document before publishing.';

/** Live (non-staged, current) document count for a course. */
async function liveMaterialCount(topicId: string): Promise<number> {
  return prisma.trainingMaterial.count({
    where: { topicId, isDeleted: false, isObsolete: false, isStaged: false, isCurrentVersion: true },
  });
}

export async function createTopic(input: CreateTopicInput, createdBy: string) {
  await assertTrainingTypesAllowed([input.trainingType, ...(input.trainingTypes ?? [])]);
  // "Create & Publish" can never be satisfied by a brand-new course: it has no questions and no
  // documents yet. Require it to be saved as a draft first, then published once its content is in.
  if ((input.status ?? 'DRAFT') === 'PUBLISHED') {
    throw AppError.badRequest(
      (input.requiresAssessment ?? true)
        ? 'A new assessment course has no questions yet — save it as a draft, add questions, then publish.'
        : 'A new reading-only course has no document yet — save it as a draft, attach the training document, then publish.',
    );
  }
  // A pass mark and an attempt limit only mean something when there IS an assessment: a reading
  // course completes by reading and acknowledging, so neither field is asked for and both fall
  // back to stored placeholders that are never read on that path. An assessment course still
  // requires both.
  const requiresAssessment = input.requiresAssessment ?? true;
  if (requiresAssessment && input.maxAttempts == null) {
    throw AppError.badRequest('Max attempts is required for a course with an assessment.');
  }
  if (requiresAssessment && input.passingScorePercent == null) {
    throw AppError.badRequest('Passing score is required for a course with an assessment.');
  }
  const maxAttempts = input.maxAttempts ?? 1;
  const passingScorePercent = input.passingScorePercent ?? 0;

  const sequence = (await prisma.trainingTopic.count()) + 1;
  const topicCode = generateTopicCode(sequence);
  const created = await prisma.trainingTopic.create({
    data: {
      topicCode,
      topicNumber: input.topicNumber ?? null,
      sopNumber: input.sopNumber ?? null,
      title: input.title,
      description: input.description ?? null,
      trainingType: input.trainingTypes?.[0] ?? input.trainingType,
      trainingTypes: (input.trainingTypes ?? [input.trainingType]) as Prisma.InputJsonValue,
      status: input.status ?? 'DRAFT', // "Save as Draft" (default) vs "Create & Publish"
      departmentId: input.departmentId ?? null,
      designationId: input.designationId ?? input.designationIds?.[0] ?? null,
      designationIds: (input.designationIds ?? (input.designationId ? [input.designationId] : [])) as Prisma.InputJsonValue,
      roleId: input.roleId ?? null,
      roleIds: (input.roleIds ?? []) as Prisma.InputJsonValue,
      requiresAssessment,
      assessmentTimeMinutes: input.assessmentTimeMinutes ?? null,
      signatoryUserIds: (input.signatories?.length ? input.signatories.map((s) => s.userId) : input.signatoryUserIds ?? []) as Prisma.InputJsonValue,
      signatories: (input.signatories ?? []) as Prisma.InputJsonValue,
      sequenceIndex: input.sequenceIndex ?? null,
      durationMinutes: input.durationMinutes ?? 0, // Page 8: optional; defaults to 0 when omitted
      passingScorePercent,
      maxAttempts,
      questionLimit: input.questionLimit ?? null,
      ...(input.randomizeQuestions !== undefined ? { randomizeQuestions: input.randomizeQuestions } : {}),
      ...(input.showExplanations !== undefined ? { showExplanations: input.showExplanations } : {}),
      ...(input.blockAfterMaxAttempts !== undefined ? { blockAfterMaxAttempts: input.blockAfterMaxAttempts } : {}),
      refresherIntervalMonths: input.refresherIntervalMonths ?? null,
      materialViewSeconds: input.materialViewSeconds ?? null,
      effectiveDate: input.effectiveDate ?? null,
      reviewDate: input.reviewDate ?? null,
      dueDate: input.dueDate ?? null,
      currentVersion: 1,
      createdBy,
    },
  });
  // Task-1: reflect the selected functional roles into the TNI requirement matrix.
  await syncTniRequirementsFromTopic(created.id, input.designationIds ?? (input.designationId ? [input.designationId] : []), createdBy);
  return created;
}

/**
 * Plain metadata update. topicCode is PERMANENTLY locked and never updatable here.
 * passingScorePercent IS accepted here, but on a PUBLISHED course it (like every field)
 * is staged into draftMeta and only goes live via the e-signed publish.
 *
 * G4: if the course is PUBLISHED, the edits are NOT applied to the live record — they
 * are staged in `draftMeta` (a draft working copy). The published version stays live
 * and unchanged until `publishDraftChanges` promotes the draft (e-signed, confirmed).
 */
export async function updateTopic(id: string, input: UpdateTopicInput) {
  const topic = await getTopic(id);
  await assertTrainingTypesAllowed([input.trainingType, ...(input.trainingTypes ?? [])]);
  const data: Prisma.TrainingTopicUpdateInput = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.topicNumber !== undefined ? { topicNumber: input.topicNumber ?? null } : {}),
      ...(input.sopNumber !== undefined ? { sopNumber: input.sopNumber ?? null } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.trainingTypes !== undefined
        ? { trainingTypes: input.trainingTypes as Prisma.InputJsonValue, ...(input.trainingTypes[0] ? { trainingType: input.trainingTypes[0] } : {}) }
        : input.trainingType !== undefined
          ? { trainingType: input.trainingType }
          : {}),
      ...(input.departmentId !== undefined ? { departmentId: input.departmentId ?? null } : {}),
      ...(input.designationIds !== undefined
        ? { designationIds: input.designationIds as Prisma.InputJsonValue, designationId: input.designationIds[0] ?? null }
        : input.designationId !== undefined
          ? { designationId: input.designationId ?? null }
          : {}),
      ...(input.roleId !== undefined ? { roleId: input.roleId ?? null } : {}),
      ...(input.roleIds !== undefined ? { roleIds: (input.roleIds ?? []) as Prisma.InputJsonValue } : {}),
      ...(input.requiresAssessment !== undefined ? { requiresAssessment: input.requiresAssessment } : {}),
      ...(input.passingScorePercent !== undefined ? { passingScorePercent: input.passingScorePercent } : {}),
      ...(input.assessmentTimeMinutes !== undefined ? { assessmentTimeMinutes: input.assessmentTimeMinutes ?? null } : {}),
      ...(input.signatories !== undefined
        ? { signatories: input.signatories as Prisma.InputJsonValue, signatoryUserIds: input.signatories.map((s) => s.userId) as Prisma.InputJsonValue }
        : input.signatoryUserIds !== undefined
          ? { signatoryUserIds: (input.signatoryUserIds ?? []) as Prisma.InputJsonValue }
          : {}),
      ...(input.sequenceIndex !== undefined ? { sequenceIndex: input.sequenceIndex ?? null } : {}),
      ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
      // 0 means "no refresher" and is stored as null, so clearing the field in the UI actually
      // removes the refresher rather than leaving a falsy 0 behind.
      ...(input.refresherIntervalMonths !== undefined
        ? { refresherIntervalMonths: input.refresherIntervalMonths || null }
        : {}),
      ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
      ...(input.questionLimit !== undefined ? { questionLimit: input.questionLimit ?? null } : {}),
      ...(input.randomizeQuestions !== undefined ? { randomizeQuestions: input.randomizeQuestions } : {}),
      ...(input.showExplanations !== undefined ? { showExplanations: input.showExplanations } : {}),
      ...(input.blockAfterMaxAttempts !== undefined ? { blockAfterMaxAttempts: input.blockAfterMaxAttempts } : {}),
      ...(input.materialViewSeconds !== undefined ? { materialViewSeconds: input.materialViewSeconds ?? null } : {}),
      ...(input.effectiveDate !== undefined ? { effectiveDate: input.effectiveDate ?? null } : {}),
      ...(input.reviewDate !== undefined ? { reviewDate: input.reviewDate ?? null } : {}),
      ...(input.dueDate !== undefined ? { dueDate: input.dueDate ?? null } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };

  if (topic.status === 'PUBLISHED') {
    // G4: stage the edit as a draft working copy; do not touch the live published record.
    // TNI stays in sync with the LIVE roles; it is re-synced when the draft is published.
    return prisma.trainingTopic.update({ where: { id }, data: { draftMeta: data as Prisma.InputJsonValue } });
  }
  const updated = await prisma.trainingTopic.update({ where: { id }, data });
  // Task-1: when functional roles change, reflect them into the TNI requirement matrix.
  if (input.designationIds !== undefined || input.designationId !== undefined) {
    const actor = auditContext.getStore()?.actor.userId ?? 'SYSTEM';
    await syncTniRequirementsFromTopic(id, updated.designationIds ?? [], actor);
  }
  return updated;
}

/**
 * G2/G4: promote a published course's pending draft changes to the live record — both
 * the staged metadata (draftMeta) AND any staged material files — then clear the draft.
 * This replaces the old full-course "Revise (new version)" clone: the published course
 * stays the same id and stays live; edits are applied in place only on this controlled,
 * e-signed publish. The caller confirms first.
 */
export async function publishDraftChanges(id: string, req: Request) {
  const topic = await getTopic(id);
  if (topic.status !== 'PUBLISHED') throw AppError.conflict('Only a published course can publish draft changes.');
  const [stagedCount, stagedQuestionCount, pendingRemovalCount] = await Promise.all([
    prisma.trainingMaterial.count({ where: { topicId: id, isDeleted: false, isStaged: true } }),
    prisma.question.count({ where: { topicId: id, isDeleted: false, isStaged: true } }),
    prisma.question.count({ where: { topicId: id, isDeleted: false, pendingRemoval: true } }),
  ]);
  if (!topic.draftMeta && stagedCount === 0 && stagedQuestionCount === 0 && pendingRemovalCount === 0) {
    throw AppError.badRequest('There are no pending draft changes to publish.');
  }
  // Block publishing changes that would leave an assessment course with no questions (e.g. a
  // staged removal of the last one). Use the EFFECTIVE requiresAssessment AFTER this publish —
  // a staged edit that turns "Requires assessment" off (held in draftMeta) must be allowed
  // through, otherwise a legacy course with no questions could never be fixed.
  const stagedMeta = (topic.draftMeta ?? {}) as Record<string, unknown>;
  const willRequireAssessment = 'requiresAssessment' in stagedMeta ? !!stagedMeta.requiresAssessment : topic.requiresAssessment;
  if (willRequireAssessment) {
    const liveKept = await prisma.question.count({
      where: { topicId: id, isActive: true, isDeleted: false, isStaged: false, pendingRemoval: false },
    });
    if (liveKept + stagedQuestionCount === 0) throw AppError.badRequest(NO_QUESTIONS_TO_PUBLISH_MSG);
  } else if ((await liveMaterialCount(id)) + stagedCount === 0) {
    // Turning a course into (or keeping it as) reading-only requires something to read — count
    // live documents plus any staged uploads that go live with this publish.
    throw AppError.badRequest(NO_MATERIAL_TO_PUBLISH_MSG);
  }
  await signFromRequest(req, 'TrainingTopic', id, 'Approved');
  auditContext.setActionOverride('UPDATE');

  // G3/G4: promote staged material files to live. A staged REPLACEMENT supersedes the
  // file it replaces (old → obsolete/version-history); the staged file becomes current.
  if (stagedCount > 0) {
    const staged = await prisma.trainingMaterial.findMany({
      where: { topicId: id, isDeleted: false, isStaged: true },
      select: { id: true, replacesMaterialId: true },
    });
    const replacedIds = staged.map((s) => s.replacesMaterialId).filter((v): v is string => !!v);
    if (replacedIds.length) {
      await prisma.trainingMaterial.updateMany({
        where: { id: { in: replacedIds }, isDeleted: false },
        data: { isCurrentVersion: false, isObsolete: true, archivedAt: new Date(), archivedBy: req.user!.id },
      });
    }
    await prisma.trainingMaterial.updateMany({
      where: { topicId: id, isDeleted: false, isStaged: true },
      data: { isStaged: false, isCurrentVersion: true },
    });
  }

  // G4: promote staged questions to live. A staged EDIT supersedes the live question it
  // replaces (old → soft-deleted); the staged question becomes a live assessment question.
  let questionEdits = 0;
  let questionAdds = 0;
  if (stagedQuestionCount > 0) {
    const stagedQs = await prisma.question.findMany({
      where: { topicId: id, isDeleted: false, isStaged: true },
      select: { id: true, supersedesQuestionId: true },
    });
    const supersededIds = stagedQs.map((q) => q.supersedesQuestionId).filter((v): v is string => !!v);
    questionEdits = supersededIds.length;
    questionAdds = stagedQs.length - supersededIds.length;
    if (supersededIds.length) {
      await prisma.question.updateMany({
        where: { id: { in: supersededIds }, isDeleted: false },
        data: { isActive: false, isDeleted: true },
      });
    }
    await prisma.question.updateMany({
      where: { topicId: id, isDeleted: false, isStaged: true },
      data: { isStaged: false },
    });
  }

  // Apply staged question REMOVALS: live questions flagged pendingRemoval are soft-deleted.
  if (pendingRemovalCount > 0) {
    await prisma.question.updateMany({
      where: { topicId: id, isDeleted: false, pendingRemoval: true },
      data: { isActive: false, isDeleted: true, pendingRemoval: false },
    });
  }

  // Every publish of pending changes is a new controlled version: bump currentVersion
  // ONCE (regardless of how many changes are batched) and clear the staged metadata.
  // Staged per-material read-time changes are held under a non-column key
  // (materialReadTimes) — apply them to the live materials and strip the key before it is
  // spread onto the course (Prisma would reject the unknown field).
  const { materialReadTimes, ...draft } = (topic.draftMeta ?? {}) as Prisma.TrainingTopicUpdateInput & {
    materialReadTimes?: Record<string, number>;
  };
  let readTimeChanges = 0;
  if (materialReadTimes && Object.keys(materialReadTimes).length) {
    for (const [materialId, secs] of Object.entries(materialReadTimes)) {
      await prisma.trainingMaterial.updateMany({ where: { id: materialId, isDeleted: false }, data: { requiredViewSeconds: secs } });
      readTimeChanges += 1;
    }
  }
  // Every publish of pending changes is a new controlled version: bump currentVersion
  // ONCE (regardless of how many changes are batched) and clear the staged metadata.
  const promoted = await prisma.trainingTopic.update({
    where: { id },
    data: { ...draft, draftMeta: null, currentVersion: { increment: 1 } },
  });
  // When the course-level due date was changed in this edit, reflect it on the users already
  // assigned this course (open assignments only) — otherwise a due date added/changed after
  // publish would never reach the people already working on it. A past/removed date clears it
  // so no one is pushed straight into "overdue".
  if ('dueDate' in draft) {
    const today = startOfDay(new Date());
    const due = promoted.dueDate && promoted.dueDate >= today ? promoted.dueDate : null;
    await prisma.trainingAssignment.updateMany({
      where: { topicId: id, isDeleted: false, status: { in: ['PENDING', 'IN_PROGRESS'] } },
      data: { dueDate: due },
    });
  }
  // Recompute course duration from the now-current materials' reading times (a staged
  // read-time change only takes effect here, on the controlled publish).
  {
    const mats = await prisma.trainingMaterial.findMany({
      where: { topicId: id, isDeleted: false, isCurrentVersion: true, isObsolete: false },
      select: { requiredViewSeconds: true },
    });
    const totalSeconds = mats.reduce((s, m) => s + (m.requiredViewSeconds ?? 0), 0);
    if (totalSeconds > 0) await prisma.trainingTopic.update({ where: { id }, data: { durationMinutes: Math.ceil(totalSeconds / 60) } });
  }
  // Task-1: staged functional-role changes are now live — re-sync the TNI matrix.
  await syncTniRequirementsFromTopic(id, promoted.designationIds ?? [], req.user!.id);

  // One version-history entry describing the batch of changes published in this version.
  const parts: string[] = [];
  if (topic.draftMeta) {
    const draftFieldKeys = Object.keys(topic.draftMeta as Record<string, unknown>).filter((k) => k !== 'materialReadTimes');
    if (draftFieldKeys.length) parts.push('course details updated');
  }
  if (readTimeChanges > 0) parts.push(`${readTimeChanges} material read-time change(s)`);
  if (stagedCount > 0) parts.push(`${stagedCount} material change(s)`);
  if (questionAdds > 0) parts.push(`${questionAdds} question(s) added`);
  if (questionEdits > 0) parts.push(`${questionEdits} question(s) edited`);
  if (pendingRemovalCount > 0) parts.push(`${pendingRemovalCount} question(s) removed`);
  await snapshotVersion({
    topicId: id,
    version: promoted.currentVersion,
    changedBy: req.user!.id,
    reason: auditContext.getStore()?.reasonForChange ?? null,
    note: `Published changes: ${parts.join('; ')}`,
  });

  // After promoting the draft, refresh the signatory completion records (so signatories
  // added/changed during the edit get their COMPLETED record), and assign any newly-
  // matching functional-role users.
  await markSignatoriesComplete(id, req.user!.id);
  await assignToFunctionalRoleHolders(promoted, req.user!.id);
  // Re-training on revision: everyone who completed the prior version must re-qualify on
  // the new one (their old completion + certificate stay on record; a fresh task appears).
  await reassignCompletedUsersForRevision(id, req.user!.id);
  return promoted;
}

/**
 * 4.3 / Step 3: change a course's lifecycle status (publish / archive / submit for
 * review). Publishing and archiving are controlled GMP transitions and require a
 * two-component e-signature; the reason is captured by the route middleware.
 * When publishing, the effective date is stamped if not already set.
 */
export async function updateTopicStatus(id: string, status: TopicStatus, req: Request) {
  const topic = await getTopic(id);
  // Block publishing a misconfigured course (before consuming the e-signature): an assessment
  // course with no questions, or a reading-only course with no document to read.
  if (status === 'PUBLISHED') {
    if (topic.requiresAssessment) {
      const questionCount = await prisma.question.count({ where: { topicId: id, isActive: true, isDeleted: false, isStaged: false } });
      if (questionCount === 0) throw AppError.badRequest(NO_QUESTIONS_TO_PUBLISH_MSG);
    } else if ((await liveMaterialCount(id)) === 0) {
      throw AppError.badRequest(NO_MATERIAL_TO_PUBLISH_MSG);
    }
  }
  // Every controlled lifecycle transition is e-signed (publish / unpublish / archive).
  const meaning = status === 'PUBLISHED' ? 'Approved' : status === 'ARCHIVED' ? 'Performed' : 'Reviewed';
  await signFromRequest(req, 'TrainingTopic', id, meaning);
  const updated = await prisma.trainingTopic.update({
    where: { id },
    data: {
      status,
      // The effective date is optional and author-controlled: publishing no longer stamps
      // today's date when it was left blank. An unset effective date stays unset.
      // CR-26: Unpublish (→ DRAFT / UNDER_REVIEW) must NOT archive — it returns the
      // course to an editable, active state. Only an explicit Archive deactivates it.
      isActive: status !== 'ARCHIVED',
    },
  });
  // CR-51: on publish, the prepared/reviewed/approved signatories are deemed trained
  // on this course — record a COMPLETED assignment so it shows in their records.
  if (status === 'PUBLISHED') {
    await markSignatoriesComplete(updated.id, req.user!.id);
    // Auto-assign the published course to everyone holding its functional role(s).
    await assignToFunctionalRoleHolders(updated, req.user!.id);
  }
  return updated;
}

/** Merge a user's functional roles (primary designationId + designationIds array). */
function functionalRoleIdsOf(u: { designationId?: string | null; designationIds?: unknown }): string[] {
  const arr = Array.isArray(u.designationIds) ? (u.designationIds as string[]) : [];
  return u.designationId && !arr.includes(u.designationId) ? [...arr, u.designationId] : arr;
}

/**
 * On publish (and re-publish), auto-assign the course to every active user whose
 * functional role(s) match the course's target functional role(s) (designationIds).
 * Creates a PENDING ROLE_SPECIFIC assignment per user, skipping anyone who already has
 * an active/completed assignment for the course. TNI remains the separate planned flow.
 * Best-effort — never blocks the publish transition.
 */
async function assignToFunctionalRoleHolders(
  topic: { id: string; designationId?: string | null; designationIds?: unknown; dueDate?: Date | null },
  actorId: string,
) {
  try {
    const targets = new Set(functionalRoleIdsOf(topic));
    if (!targets.size) return; // no target functional role → nothing to auto-assign.
    // Apply the course-level due date to these role-based assignments; drop a past date so a
    // freshly-published course never lands its role holders straight into "overdue".
    const dueDate = topic.dueDate && topic.dueDate >= startOfDay(new Date()) ? topic.dueDate : null;
    const users = await prisma.user.findMany({
      where: { isActive: true, isDeleted: false },
      select: { id: true, designationId: true, designationIds: true },
    });
    for (const u of users) {
      if (!functionalRoleIdsOf(u).some((r) => targets.has(r))) continue;
      const exists = await prisma.trainingAssignment.findFirst({
        where: { userId: u.id, topicId: topic.id, isDeleted: false, status: { notIn: ['WAIVED'] } },
      });
      if (exists) continue;
      const a = await prisma.trainingAssignment.create({
        data: { userId: u.id, topicId: topic.id, assignmentType: 'ROLE_SPECIFIC', status: 'PENDING', dueDate, assignedBy: actorId, createdBy: actorId },
      });
      await notifyTrainingAssigned(a.userId, a.topicId, a.dueDate);
    }
  } catch {
    /* best-effort: a notification/assignment hiccup must not block publish */
  }
}

/**
 * Re-training on revision: when a new course version is published, every user who had
 * COMPLETED the course must re-qualify on the new version. For each such user we create a
 * FRESH pending assignment while LEAVING the old COMPLETED assignment (and its certificate /
 * assessment attempts, which are versioned) untouched — so the prior completion stays on
 * record for the user, their supervisor, and reports, and a new re-training task appears.
 * The version-aware guards in assessment.service allow the re-take with a fresh attempt set.
 *
 * Users who already have an ACTIVE (not-completed, not-waived) assignment are skipped so a
 * repeated publish never stacks duplicate pending rows. Best-effort — never blocks publish.
 */
async function reassignCompletedUsersForRevision(topicId: string, actorId: string) {
  try {
    const assignments = await prisma.trainingAssignment.findMany({
      where: { topicId, isDeleted: false },
      select: { userId: true, status: true },
    });
    // Users with a completed record, minus anyone who already has an active (re-)assignment.
    const completedUserIds = new Set(assignments.filter((a) => a.status === 'COMPLETED').map((a) => a.userId));
    const activeUserIds = new Set(
      assignments.filter((a) => a.status !== 'COMPLETED' && a.status !== 'WAIVED').map((a) => a.userId),
    );
    for (const userId of completedUserIds) {
      if (activeUserIds.has(userId)) continue; // already has a pending/in-progress re-training
      const a = await prisma.trainingAssignment.create({
        data: { userId, topicId, assignmentType: 'ROLE_SPECIFIC', status: 'PENDING', assignedBy: actorId, createdBy: actorId },
      });
      await notifyTrainingAssigned(a.userId, a.topicId, null);
    }
  } catch {
    /* best-effort: re-training assignment must not block the version publish */
  }
}

/**
 * CR-51: ensure each signatory user has a COMPLETED training record for this course.
 * Best-effort — never blocks the publish transition.
 */
async function markSignatoriesComplete(topicId: string, actorId: string) {
  try {
    const topic = await prisma.trainingTopic.findFirst({ where: { id: topicId } });
    const signatoryIds = Array.from(new Set(((topic?.signatoryUserIds as string[]) ?? []).filter(Boolean)));
    if (!signatoryIds.length) return;
    const now = new Date();
    for (const userId of signatoryIds) {
      const existing = await prisma.trainingAssignment.findFirst({ where: { userId, topicId, isDeleted: false } });
      if (existing) {
        if (existing.status !== 'COMPLETED' && existing.status !== 'NOT_REQUIRED') {
          await prisma.trainingAssignment.update({ where: { id: existing.id }, data: { status: 'COMPLETED' } });
        }
      } else {
        await prisma.trainingAssignment.create({
          data: {
            userId,
            topicId,
            assignmentType: 'PERSON_SPECIFIC',
            status: 'COMPLETED',
            assignedBy: actorId,
            createdBy: actorId,
          },
        });
      }
    }
  } catch {
    /* signatory auto-completion is best-effort */
  }
}

/**
 * Create a new content version of a course. A NEW TrainingTopic row is written
 * (currentVersion + 1, parentTopicId = original); the OLD version is archived and
 * its materials/questions are snapshotted, preserving completed-training links to
 * the old version. Material migration to the new version:
 *
 *  - STAGED files on the old course (added/replaced/attached while published) are
 *    PROMOTED onto the new version as the current files.
 *  - UNCHANGED current files (not targeted by a staged Replace) are CARRIED
 *    FORWARD (file copied on disk → independent lineage) onto the new version.
 *  - the old version's current files are ARCHIVED (isObsolete + archivedAt/By +
 *    changeReason) and remain visible only in Archived Materials / history.
 *  - the live question set is COPIED to the new version so it is usable.
 */
/**
 * Clone a course ("Clone Course", courseManagement:clone) into a NEW, independent course.
 *
 * The copy is a DRAFT at version 1 with its own course code, so nothing about it is live
 * until someone with Publish publishes it. It carries the settings, functional roles, the
 * current (non-staged) materials and the live, active question set. It deliberately does
 * NOT carry assignments, attempts, certificates, version history, staged draft edits or
 * bundle membership — those belong to the source course's record, and adding the copy to
 * a bundle would push it to that bundle's learners.
 *
 * E-signed (Approved): the copy is a new controlled record. The source is unchanged.
 *
 * All or nothing. The signature is verified first, then the files are copied, and only then
 * is the course written — together with its materials, questions, TNI rows, the signature
 * and every audit row — in ONE transaction. If any step fails, the transaction writes
 * nothing and the copied files are deleted, so a failure never leaves a half-built draft
 * and a retry starts clean.
 */
export async function cloneTopic(id: string, input: { title?: string }, req: Request) {
  const src = await prisma.trainingTopic.findFirst({ where: { id, isDeleted: false } });
  if (!src) throw AppError.notFound('Course not found');

  // Check every file BEFORE anything is copied or signed, so a missing file refuses the
  // clone cleanly.
  const materials = await prisma.trainingMaterial.findMany({
    where: { topicId: src.id, isDeleted: false, isStaged: false, isCurrentVersion: true, isObsolete: false },
  });
  for (const m of materials) {
    if (!(await storage.objectExists(m.filePath))) {
      throw AppError.conflict(`Material "${m.originalFileName}" is missing from storage, so the course cannot be cloned.`);
    }
  }
  // The live, active question set (no staged edits/adds, no pending removals).
  const questions = await prisma.question.findMany({
    where: { topicId: src.id, isDeleted: false, isActive: { not: false }, isStaged: { not: true }, pendingRemoval: { not: true } },
  });

  // Wrong signature credentials refuse the clone before any file is copied.
  const signer = await verifyRequestSignature(req, 'Approved');
  const actorId = req.user!.id;

  // Copy each file to its own new object, so archiving or replacing a file on one course
  // never affects the other. On any failure, remove what was already copied.
  const copies: { source: (typeof materials)[number]; storedFileName: string; destKey: string }[] = [];
  const removeCopies = () => Promise.all(copies.map((c) => storage.removeObject(c.destKey).catch(() => undefined)));
  try {
    for (const m of materials) {
      const storedFileName = generateStoredName(m.originalFileName);
      const destKey = `materials/${storedFileName}`;
      await storage.copyObject(m.filePath, destKey);
      copies.push({ source: m, storedFileName, destKey });
    }
  } catch (err) {
    await removeCopies();
    throw err;
  }

  // generateTopicCode is sequence-based; skip past any code already taken so a deleted or
  // revised course can never cause a unique-key collision.
  let sequence = (await prisma.trainingTopic.count()) + 1;
  while (await prisma.trainingTopic.findUnique({ where: { topicCode: generateTopicCode(sequence) } })) sequence++;
  const topicCode = generateTopicCode(sequence);

  try {
    return await auditedTransaction(prisma, async (tx) => {
      const audits: AuditEntryInput[] = [];
      const signature = await recordSignature(tx, signer, 'TrainingTopic', id);
      audits.push(signature.audit);

      const created = await tx.trainingTopic.create({
        data: {
          topicCode,
          // The course number / SOP number identify the SOURCE document; the author sets the
          // copy's own numbers before publishing.
          topicNumber: null,
          sopNumber: null,
          title: input.title?.trim() || `Copy of ${src.title}`,
          description: src.description,
          trainingType: src.trainingType,
          trainingTypes: (src.trainingTypes ?? [src.trainingType]) as Prisma.InputJsonValue,
          status: 'DRAFT',
          departmentId: src.departmentId,
          designationId: src.designationId,
          designationIds: (src.designationIds ?? []) as Prisma.InputJsonValue,
          roleId: src.roleId,
          roleIds: (src.roleIds ?? []) as Prisma.InputJsonValue,
          requiresAssessment: src.requiresAssessment,
          assessmentTimeMinutes: src.assessmentTimeMinutes,
          signatoryUserIds: (src.signatoryUserIds ?? []) as Prisma.InputJsonValue,
          signatories: (src.signatories ?? []) as Prisma.InputJsonValue,
          sequenceIndex: null,
          durationMinutes: src.durationMinutes,
          passingScorePercent: src.passingScorePercent,
          maxAttempts: src.maxAttempts,
          questionLimit: src.questionLimit,
          randomizeQuestions: src.randomizeQuestions,
          showExplanations: src.showExplanations,
          blockAfterMaxAttempts: src.blockAfterMaxAttempts,
          refresherIntervalMonths: src.refresherIntervalMonths,
          materialViewSeconds: src.materialViewSeconds,
          // Dates are author-controlled for the new document; never inherited.
          effectiveDate: null,
          reviewDate: null,
          currentVersion: 1,
          createdBy: actorId,
        },
      });
      audits.push({ action: 'CREATE', entityType: 'TrainingTopic', entityId: created.id, newValue: { ...(sanitizeForAudit(created) as object), clonedFromTopicId: src.id } });

      for (const c of copies) {
        const material = await tx.trainingMaterial.create({
          data: {
            topicId: created.id,
            originalFileName: c.source.originalFileName,
            storedFileName: c.storedFileName,
            filePath: c.destKey,
            fileType: c.source.fileType,
            fileSize: c.source.fileSize,
            requiredViewSeconds: c.source.requiredViewSeconds,
            version: 1,
            isCurrentVersion: true,
            createdBy: actorId,
          },
        });
        audits.push({ action: 'CREATE', entityType: 'TrainingMaterial', entityId: material.id, newValue: sanitizeForAudit(material) });
      }

      for (const q of questions) {
        const question = await tx.question.create({
          data: {
            topicId: created.id,
            topicVersion: 1,
            questionText: q.questionText,
            questionType: q.questionType,
            options: q.options === null ? null : (q.options as Prisma.InputJsonValue),
            correctAnswer: q.correctAnswer as Prisma.InputJsonValue,
            explanation: q.explanation,
            helpText: q.helpText,
            isMandatory: q.isMandatory,
            ...(q.shuffleOptions != null ? { shuffleOptions: q.shuffleOptions } : {}),
            createdBy: actorId,
          },
        });
        audits.push({ action: 'CREATE', entityType: 'Question', entityId: question.id, newValue: sanitizeForAudit(question) });
      }

      // Same TNI requirement sync a newly created course gets.
      await syncTniRequirementsFromTopic(
        created.id, (src.designationIds as string[] | null) ?? (src.designationId ? [src.designationId] : []), actorId, tx, audits,
      );
      return {
        result: { ...created, clonedFromTopicId: src.id, materialCount: copies.length, questionCount: questions.length },
        audits,
      };
    });
  } catch (err) {
    await removeCopies();
    throw err;
  }
}

/**
 * Create a new content version of a course.
 *
 * NOT routed since permission catalog v2: the `/topics/:id/revise` route and the
 * "Revise (New Version)" toggle were removed (Edit + Publish already versions a course,
 * and Clone covers copying). Kept, per repo convention, rather than deleted.
 */
export async function reviseTopic(id: string, req: Request) {
  const old = await prisma.trainingTopic.findFirst({ where: { id, isDeleted: false } });
  if (!old) throw AppError.notFound('Training course not found');

  // Only the CURRENT version may be revised. Revising an already-superseded version
  // would create a parallel "published" version (two live versions of one course)
  // and is almost always a mistake — point the user at the active version instead.
  if (old.supersededByTopicId) {
    throw AppError.badRequest('This version has already been superseded by a newer revision. Open the current version of the course and revise that instead.');
  }

  // Controlled GMP change — a revision requires a two-component e-signature.
  await signFromRequest(req, 'TrainingTopic', id, 'Approved');

  const actorId = req.user!.id;
  const reason = auditContext.getStore()?.reasonForChange ?? null;
  // topicCode is @unique; a revision keeps the base code (the part before any
  // "-vN" suffix) and appends the new version so traceability is preserved.
  // Earlier revisions in this family may already occupy some "-vN" codes (e.g. a
  // version was revised more than once), so advance past any existing code to
  // guarantee uniqueness — otherwise the create hits a P2002 (409) collision.
  const baseCode = old.topicCode.replace(/-v\d+$/, '');
  // The new version is exactly ONE past the highest version anywhere in this course
  // family (the base code itself = v1, plus every "<base>-vN" revision). This keeps
  // the increment a consistent +1 from the true latest — never +2 or backwards —
  // regardless of which version was revised, and the topicCode stays unique.
  const family = await prisma.trainingTopic.findMany({
    where: { OR: [{ topicCode: baseCode }, { topicCode: { startsWith: `${baseCode}-v` } }] },
    select: { currentVersion: true },
  });
  const maxVersion = family.reduce((m, t) => Math.max(m, t.currentVersion), old.currentVersion);
  let nextVersion = maxVersion + 1;
  // Safety against any pre-existing code/version drift in the data: never collide.
  while (await prisma.trainingTopic.findUnique({ where: { topicCode: `${baseCode}-v${nextVersion}` } })) {
    nextVersion++;
  }
  // The revised version carries forward all SOP metadata and becomes the active
  // version (inherits the old status; a previously-archived course re-publishes).
  const created = await prisma.trainingTopic.create({
    data: {
      topicCode: `${baseCode}-v${nextVersion}`,
      topicNumber: old.topicNumber,
      sopNumber: old.sopNumber,
      title: old.title,
      description: old.description,
      trainingType: old.trainingType,
      trainingTypes: (old.trainingTypes ?? [old.trainingType]) as Prisma.InputJsonValue,
      status: old.status === 'ARCHIVED' ? 'PUBLISHED' : old.status,
      departmentId: old.departmentId,
      designationId: old.designationId,
      designationIds: (old.designationIds ?? []) as Prisma.InputJsonValue,
      roleId: old.roleId,
      roleIds: old.roleIds as Prisma.InputJsonValue,
      requiresAssessment: old.requiresAssessment,
      assessmentTimeMinutes: old.assessmentTimeMinutes,
      signatoryUserIds: old.signatoryUserIds as Prisma.InputJsonValue,
      signatories: old.signatories as Prisma.InputJsonValue,
      sequenceIndex: old.sequenceIndex,
      durationMinutes: old.durationMinutes,
      passingScorePercent: old.passingScorePercent,
      maxAttempts: old.maxAttempts,
      questionLimit: old.questionLimit,
      randomizeQuestions: old.randomizeQuestions,
      showExplanations: old.showExplanations,
      blockAfterMaxAttempts: old.blockAfterMaxAttempts,
      refresherIntervalMonths: old.refresherIntervalMonths,
      materialViewSeconds: old.materialViewSeconds,
      // Carry the previous version's effective date forward rather than inventing today's —
      // the effective date is author-controlled and may legitimately be unset.
      effectiveDate: old.effectiveDate,
      reviewDate: old.reviewDate,
      currentVersion: nextVersion,
      parentTopicId: old.id, // links this revision back to its immediate predecessor
      createdBy: actorId,
    },
  });

  // Gather the old course's staged + current materials.
  const [staged, current] = await Promise.all([
    prisma.trainingMaterial.findMany({ where: { topicId: old.id, isDeleted: false, isStaged: true } }),
    prisma.trainingMaterial.findMany({
      where: { topicId: old.id, isDeleted: false, isStaged: false, isCurrentVersion: true, isObsolete: false },
    }),
  ]);
  const replacedIds = new Set(staged.map((s) => s.replacesMaterialId).filter(Boolean) as string[]);

  // Carry forward unchanged current files (those not superseded by a staged Replace).
  for (const m of current) {
    if (replacedIds.has(m.id)) continue;
    const storedFileName = generateStoredName(m.originalFileName);
    const destKey = `materials/${storedFileName}`;
    if (await storage.objectExists(m.filePath)) await storage.copyObject(m.filePath, destKey);
    await prisma.trainingMaterial.create({
      data: {
        topicId: created.id,
        originalFileName: m.originalFileName,
        storedFileName,
        filePath: destKey,
        fileType: m.fileType,
        fileSize: m.fileSize,
        requiredViewSeconds: m.requiredViewSeconds,
        version: m.version,
        isCurrentVersion: true,
        createdBy: actorId,
      },
    });
  }

  // Promote staged files onto the new version (the file is already on disk).
  for (const s of staged) {
    await prisma.trainingMaterial.update({
      where: { id: s.id },
      data: { topicId: created.id, isStaged: false, isCurrentVersion: true, isObsolete: false, replacesMaterialId: null },
    });
  }

  // Copy the live question set onto the new version so it is immediately usable.
  // TOPIC-1: copy only the LIVE questions forward. Excluding staged edits/adds and
  // pending-removal flags prevents duplicates, un-published edits silently going live, and
  // questions staged for removal being resurrected on the new version. (`{ not: true }`
  // also matches records where the flag is absent, per Prisma+Mongo semantics.)
  // Inactive questions are not part of the live paper, so they are not carried forward.
  const questions = await prisma.question.findMany({
    where: { topicId: old.id, isDeleted: false, isActive: { not: false }, isStaged: { not: true }, pendingRemoval: { not: true } },
  });
  for (const q of questions) {
    await prisma.question.create({
      data: {
        topicId: created.id,
        topicVersion: nextVersion,
        ...(q.shuffleOptions != null ? { shuffleOptions: q.shuffleOptions } : {}),
        questionText: q.questionText,
        questionType: q.questionType,
        options: q.options === null ? null : (q.options as Prisma.InputJsonValue),
        correctAnswer: q.correctAnswer as Prisma.InputJsonValue,
        explanation: q.explanation,
        helpText: q.helpText,
        isMandatory: q.isMandatory,
        createdBy: actorId,
      },
    });
  }

  // 4.4: snapshot the SUPERSEDED version (its current materials + question set as
  // they were) BEFORE archiving its materials, so history shows the old files.
  await snapshotVersion({
    topicId: old.id,
    version: old.currentVersion,
    changedBy: actorId,
    reason,
    note: `Revised to v${nextVersion}`,
  });

  // Archive the old version's current files → Archived Materials / version history,
  // stamping who/when/why so the archive view shows the full change context.
  await prisma.trainingMaterial.updateMany({
    where: { topicId: old.id, isDeleted: false, isCurrentVersion: true },
    data: { isCurrentVersion: false, isObsolete: true, archivedAt: new Date(), archivedBy: actorId, changeReason: reason },
  });

  // Auto-archive the superseded version: it moves to Version History and is no
  // longer active, visible to trainees, or assignable. Completed records and the
  // history snapshot keep it fully traceable (no hard delete).
  await prisma.trainingTopic.update({
    where: { id: old.id },
    data: { status: 'ARCHIVED', isActive: false, supersededByTopicId: created.id },
  });

  // GMP re-training: a revised SOP/course must be re-completed on the new version.
  // Auto-assign the new version (PENDING) to every user who had the previous version
  // (any status except WAIVED/DEFERRED/NOT_REQUIRED). Their old, completed v1 assignment is kept
  // for history; the new PENDING v2 assignment reflects the current requirement.
  const priorHolders = await prisma.trainingAssignment.findMany({
    where: { topicId: old.id, isDeleted: false, status: { notIn: ['WAIVED', 'DEFERRED', 'NOT_REQUIRED'] } },
    select: { userId: true },
  });
  const holderIds = Array.from(new Set(priorHolders.map((a) => a.userId)));
  for (const uid of holderIds) {
    const exists = await prisma.trainingAssignment.findFirst({ where: { userId: uid, topicId: created.id, isDeleted: false } });
    if (exists) continue;
    await prisma.trainingAssignment.create({
      data: {
        userId: uid,
        topicId: created.id,
        assignmentType: 'COURSE_SPECIFIC',
        status: 'PENDING',
        assignedBy: actorId,
        createdBy: actorId,
      },
    });
  }

  // Carry individual exceptions forward to the new topic row. Otherwise the publish-time
  // role assignment would recreate a pending course for the exempt employee.
  await carryNotRequiredAssignmentsToRevision(old.id, created.id, actorId);

  // 7.5: notify assigned trainees (and their supervisors) that the course was revised.
  await notifyCourseRevised(old.id, reason);

  return created;
}

/**
 * Soft-delete (the only kind of delete in izLearn).
 * G5: a course may be deleted only BEFORE it is published. Once published it is part
 * of the controlled record and can only be archived (a separate, e-signed lifecycle
 * action), never deleted.
 */
export async function deactivateTopic(id: string) {
  const topic = await prisma.trainingTopic.findFirst({ where: { id, isDeleted: false }, select: { status: true } });
  if (!topic) throw AppError.notFound('Training course not found');
  if (topic.status === 'PUBLISHED') {
    throw AppError.conflict('A published course cannot be deleted. Archive it instead.');
  }
  return prisma.trainingTopic.update({ where: { id }, data: { isActive: false, isDeleted: true } });
}
