import { Request } from 'express';
import { Prisma, DocStatus } from '@prisma/client';
import DOMPurify from 'isomorphic-dompurify';
import { createHash } from 'crypto';
import { prisma } from '../config/prisma';
import { listOrderBy } from '../utils/listSort';
import { AppError } from '../utils/response';
import { auditContext } from '../utils/auditContext';
import { auditedTransaction } from '../middlewares/auditTrail.middleware';
import { hasPermission } from '../utils/permissions';
import { hasOrgWideScope, directReportIds } from '../utils/accessScope';
import { assertInTeamScope, inScope, type Scope } from '../utils/dataScope';
import { signFromRequest } from './eSignature.service';
import { notifyJdDecision } from './notification.service';
import { JD_ACK_SENTENCE, JD_WORKFLOW_LABELS, jdWorkflowStatus, updateJDTemplateSchema } from '@izlearn/shared';
import type {
  CreateJDInput,
  UpdateJDInput,
  JDTransitionInput,
  JDTemplateInput,
  UpdateJDTemplateInput,
  AcknowledgeJDInput,
  AssignJDFromTemplateInput,
  PaginationQuery,
  PermissionMatrix,
} from '@izlearn/shared';

/**
 * Versioned master templates and per-employee assignment/acknowledgement flows.
 * Stored APPROVED means issued; employee acknowledgement is recorded separately.
 * Legacy document statuses remain readable, but separate approval is retired.
 *
 *  - rich-text content is sanitised with DOMPurify before persistence (stored XSS).
 *  - assignment, revision, withdrawal and employee responses are controlled/e-signed.
 *  - editing an issued JD creates a new revision; a never-issued draft first becomes v1.
 *  - JDs are part of the permanent record and are never deleted.
 *  - plain CRUD writes are captured by the Prisma audit middleware automatically.
 */

// ---- Job descriptions -------------------------------------------------------

/**
 * Build the search OR-clauses for the JD list. Covers the columns shown in the table:
 * Title, the User and Approved-By people (relations — resolved from name → id), and
 * Status (a DocStatus enum — matched by substring against the display text, so
 * "under review" matches UNDER_REVIEW).
 */
async function jdSearchOr(search?: string): Promise<Prisma.JobDescriptionWhereInput[] | undefined> {
  if (!search) return undefined;
  const or: Prisma.JobDescriptionWhereInput[] = [{ title: { contains: search, mode: 'insensitive' } }];
  const people = await prisma.user.findMany({
    where: { fullName: { contains: search, mode: 'insensitive' } },
    select: { id: true },
  });
  if (people.length) {
    const ids = people.map((p) => p.id);
    or.push({ userId: { in: ids } });
    or.push({ approvedBy: { in: ids } });
  }
  const norm = search.trim().toLowerCase().replace(/\s+/g, '_');
  const matchingStatuses = Object.values(DocStatus).filter((s) => s.toLowerCase().includes(norm));
  if (matchingStatuses.length) or.push({ status: { in: matchingStatuses } });
  const needle = search.trim().toLowerCase();
  for (const [key, label] of Object.entries(JD_WORKFLOW_LABELS)) {
    if (!label.toLowerCase().includes(needle)) continue;
    if (key === 'AWAITING_ACKNOWLEDGEMENT') or.push(workflowWhere('awaiting'));
    else if (key === 'ACKNOWLEDGED') or.push(workflowWhere('acknowledged'));
    else if (key === 'RETURNED') or.push(workflowWhere('returned'));
    else if (key === 'SUPERSEDED' || key === 'WITHDRAWN') or.push(workflowWhere('history'));
  }
  return or;
}

function workflowWhere(filter?: string): Prisma.JobDescriptionWhereInput {
  switch (filter) {
    case 'awaiting': return { status: 'APPROVED', OR: [{ acknowledgedAt: null }, { acknowledgedAt: { isSet: false } }] };
    case 'acknowledged': return { status: 'APPROVED', acknowledgedAt: { not: null } };
    case 'returned': return { status: 'REJECTED' };
    case 'history': return { status: 'OBSOLETE' };
    case 'all': return {};
    case 'inactive': return { status: { in: ['DRAFT', 'OBSOLETE', 'REJECTED'] } };
    case 'active': return { status: { in: ['APPROVED', 'UNDER_REVIEW'] } };
    default: return { status: { not: 'OBSOLETE' } };
  }
}

type JdFamilyRow = { id: string; userId: string; parentJdId?: string | null; sourceTemplateId?: string | null; version?: number | null };
function jdFamily<T extends JdFamilyRow>(records: T[], source: JdFamilyRow): T[] {
  const rows = records.filter((row) => row.userId === source.userId);
  const connected = new Set([source.id]); let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (connected.has(row.id) && row.parentJdId && !connected.has(row.parentJdId)) { connected.add(row.parentJdId); changed = true; }
      if (row.parentJdId && connected.has(row.parentJdId) && !connected.has(row.id)) { connected.add(row.id); changed = true; }
    }
  }
  return rows.filter((row) => connected.has(row.id) || (!!source.sourceTemplateId && row.sourceTemplateId === source.sourceTemplateId));
}

/** Derive historical state and the next version across all versions, not just this page. */
async function withWorkflow<T extends JdFamilyRow & { status: string; createdAt: Date; acknowledgedAt?: Date | null }>(rows: T[]) {
  const related = rows.length ? await prisma.jobDescription.findMany({
    where: { userId: { in: [...new Set(rows.map((row) => row.userId))] } },
    select: { id: true, parentJdId: true, userId: true, sourceTemplateId: true, createdAt: true, version: true },
  }) : [];
  return rows.map((row) => ({ ...row,
    nextVersion: Math.max(row.version ?? 1, ...jdFamily(related, row).map((record) => record.version ?? 1)) + 1,
    workflowStatus: jdWorkflowStatus({ ...row, superseded: related.some((next) =>
      next.parentJdId === row.id || (!!row.sourceTemplateId && next.userId === row.userId && next.sourceTemplateId === row.sourceTemplateId && next.createdAt > row.createdAt),
    ) }),
  }));
}

export async function listJDs(
  q: PaginationQuery & { userId?: string; status?: string },
  requester?: { id: string; permissions?: Record<string, Record<string, boolean>> },
) {
  // Filter before pagination. Current includes returned JDs, while each summary
  // count uses the same visibility/search scope across every page.
  const statusFilter = workflowWhere(q.status);
  const searchOr = await jdSearchOr(q.search);
  const where: Prisma.JobDescriptionWhereInput = {
    isDeleted: false,
    ...(searchOr ? { OR: searchOr } : {}),
  };
  // Item 9 (permission-driven, no role names): "View All JDs" (jobDescription:view_all)
  // sees every JD; anyone else is limited to their direct reports' JDs. (Org-wide used to
  // be inferred from holding Users edit/approve/reset_password.)
  if (requester && !hasOrgWideScope(requester.permissions as PermissionMatrix, 'jobDescription')) {
    let allowed = await directReportIds(requester.id);
    // Honour an explicit ?userId filter only when it targets a direct report.
    if (q.userId) allowed = allowed.includes(q.userId) ? [q.userId] : [];
    // No reports (or a disallowed filter) must yield NO rows, never the whole org.
    where.userId = { in: allowed.length ? allowed : ['__no_match__'] };
  } else if (q.userId) {
    where.userId = q.userId;
  }
  const filtered = { AND: [where, statusFilter] };
  const [data, total, counts] = await Promise.all([
    prisma.jobDescription.findMany({
      where: filtered,
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      orderBy: listOrderBy(q, ['title', 'version', 'createdAt'], 'createdAt', 'desc'),
    }),
    prisma.jobDescription.count({ where: filtered }),
    Promise.all(['awaiting', 'acknowledged', 'returned', 'history'].map((filter) => prisma.jobDescription.count({ where: { AND: [where, workflowWhere(filter)] } }))),
  ]);
  const enriched = await enrichJdsForDisplay(data);
  // Whether the requester may revise / withdraw each row. Seeing a JD (View All JDs) does
  // not mean being able to change it, so the screen asks per row instead of guessing.
  const changeScope = requester && hasPermission(requester.permissions as PermissionMatrix, 'jobDescription', 'assign')
    ? await jdChangeScope(requester) : null;
  const withNames = enriched.map((d) => ({
    ...d,
    userFullName: d.employeeName,
    canManage: !!changeScope && inScope(changeScope, d.userId),
  }));
  const [awaiting, acknowledged, returned, history] = counts;
  return { data: await withWorkflow(withNames), total, page: q.page, pageSize: q.pageSize, counts: { awaiting, acknowledged, returned, history } };
}

export async function getJD(id: string) {
  const jd = await prisma.jobDescription.findFirst({ where: { id, isDeleted: false } });
  if (!jd) throw AppError.notFound('Job description not found');
  return jd;
}

/**
 * Create a JD directly (no template). Assigning a JD is a signed act within the
 * requester's JD scope — the same rules as assigning from a template. This route used to
 * have neither a scope check nor a signature.
 */
export async function createJD(input: CreateJDInput, createdBy: string, req: Request) {
  await assertCanAssignToUser(input.userId, req);
  await signFromRequest(req, 'JobDescription', 'new', 'Approved');
  return prisma.jobDescription.create({
    data: {
      userId: input.userId,
      departmentId: input.departmentId,
      roleId: input.roleId,
      title: input.title,
      content: DOMPurify.sanitize(input.content),
      version: 1,
      status: 'DRAFT',
      createdBy,
    },
  });
}

/** CR-50: the logged-in user's current (non-obsolete) assigned Job Description. */
export async function getMyJD(userId: string) {
  return prisma.jobDescription.findFirst({
    where: { userId, isDeleted: false, status: { not: 'OBSOLETE' } },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  });
}

/**
 * Resolve the referenced people (owner, assigner, approver) + department + functional
 * role for a set of JDs, so every consumer (the My-JD list, version history, printouts)
 * shows names instead of UUIDs and the printout can mirror the JD module exactly.
 */
async function enrichJdsForDisplay<
  T extends {
    userId: string;
    assignedBy: string | null;
    approvedBy: string | null;
    createdBy: string;
    departmentId: string | null;
    functionalRoleId: string | null;
  },
>(jds: T[]) {
  // "Assigned by" = whoever assigned it; fall back to the approver, then the creator,
  // so JDs that became APPROVED via the review flow (assignedBy unset) still show a name.
  const assignerOf = (j: T) => j.assignedBy ?? j.approvedBy ?? j.createdBy ?? null;
  const personIds = Array.from(
    new Set([...jds.map((j) => j.userId), ...jds.map(assignerOf), ...jds.map((j) => j.approvedBy)].filter(Boolean) as string[]),
  );
  const deptIds = Array.from(new Set(jds.map((j) => j.departmentId).filter(Boolean) as string[]));
  const roleIds = Array.from(new Set(jds.map((j) => j.functionalRoleId).filter(Boolean) as string[]));
  const [people, depts, roles] = await Promise.all([
    personIds.length
      ? prisma.user.findMany({ where: { id: { in: personIds } }, select: { id: true, fullName: true, employeeId: true } })
      : Promise.resolve([]),
    deptIds.length
      ? prisma.department.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    roleIds.length
      ? prisma.designationMaster.findMany({ where: { id: { in: roleIds } }, select: { id: true, displayName: true } })
      : Promise.resolve([]),
  ]);
  const personById = new Map(people.map((u) => [u.id, u]));
  const deptById = new Map(depts.map((d) => [d.id, d.name]));
  const roleById = new Map(roles.map((r) => [r.id, r.displayName]));
  return jds.map((j) => {
    const aid = assignerOf(j);
    const owner = personById.get(j.userId);
    return {
      ...j,
      assignedByName: aid ? personById.get(aid)?.fullName ?? null : null,
      approvedByName: j.approvedBy ? personById.get(j.approvedBy)?.fullName ?? null : null,
      employeeName: owner?.fullName ?? null,
      employeeCode: owner?.employeeId ?? null,
      departmentName: j.departmentId ? deptById.get(j.departmentId) ?? null : null,
      functionalRoleName: j.functionalRoleId ? roleById.get(j.functionalRoleId) ?? null : null,
    };
  });
}

/**
 * B1: every non-obsolete JD assigned to the logged-in user (supports holding more
 * than one active JD), newest first, with the assigning supervisor's name resolved.
 */
export async function listMyJDs(userId: string) {
  const jds = await prisma.jobDescription.findMany({
    where: { userId, isDeleted: false, status: { in: ['APPROVED', 'REJECTED'] } },
    orderBy: [{ assignedAt: 'desc' }, { version: 'desc' }, { createdAt: 'desc' }],
  });
  return withWorkflow(await enrichJdsForDisplay(jds));
}

/**
 * Visibility-gated read of another user's (non-obsolete) JDs — mirrors the CV rule:
 * readable by the owner, the owner's direct supervisor, or a SUPER_ADMIN. Lets a
 * supervisor open a team member's JD just like their CV.
 */
type JdRequester = { id: string; permissions?: Record<string, Record<string, boolean>> };

/**
 * Authorise viewing another user's JD records (permission-driven, no role names):
 * always your own; with "View All JDs" anyone; with "View Team JDs" only your DIRECT
 * reports; otherwise nobody else. Used by the single-JD read, the history endpoint, the
 * team JD view and printing, so they all enforce the SAME scope (JD-3 / JD-4).
 */
async function assertCanViewUserJDs(targetUserId: string, requester: JdRequester) {
  if (targetUserId === requester.id) return;
  const target = await prisma.user.findFirst({ where: { id: targetUserId, isDeleted: false }, select: { id: true } });
  if (!target) throw AppError.notFound('User not found');
  await assertInTeamScope(requester, 'jobDescription', targetUserId, 'view', 'This employee is outside your Job Descriptions scope.');
}

export async function getUserJDsForViewer(targetUserId: string, requester: JdRequester) {
  await assertCanViewUserJDs(targetUserId, requester);
  return listMyJDs(targetUserId);
}

/** JD-3: a single JD by id, scoped to the same viewers as the list/history endpoints. */
export async function getJDForViewer(id: string, requester: JdRequester) {
  const jd = await getJD(id);
  await assertCanViewUserJDs(jd.userId, requester);
  return (await withWorkflow([jd]))[0];
}

/**
 * One JD, name-resolved, for the server-rendered printout.
 *
 * `self` resolves the caller's OWN live JD instead of taking an id from the browser, which is
 * how "My Job Description" prints. Either way the record is re-read here, so the PDF reflects
 * what is stored rather than what the page happened to be showing.
 */
export async function getJDForPrint(
  opts: { id?: string; self?: boolean },
  requester: JdRequester,
) {
  const jd = opts.self ? await getMyJD(requester.id) : opts.id ? await getJDForViewer(opts.id, requester) : null;
  if (!jd) throw AppError.notFound('No job description found.');
  const [enriched] = await enrichJdsForDisplay([jd]);
  return (await withWorkflow([enriched]))[0];
}

/** JD-4: a user's JD version history, viewer-scoped (was unscoped). */
export async function getEmployeeJDHistoryForViewer(targetUserId: string, requester: JdRequester) {
  await assertCanViewUserJDs(targetUserId, requester);
  return getEmployeeJDHistory(targetUserId);
}

/**
 * Whose JDs the requester may CHANGE (assign, revise, withdraw, restore, issue a template
 * update to): everyone with "Assign / Revise / Withdraw All JDs" (`assign_all`), otherwise
 * their direct reports. This is deliberately separate from what they may SEE: "View All
 * JDs" lets a supervisor read every JD while still changing only their own team's.
 */
async function jdChangeScope(requester: JdRequester): Promise<Scope> {
  if (hasPermission(requester.permissions as PermissionMatrix, 'jobDescription', 'assign_all')) return { all: true };
  return { all: false, userIds: await directReportIds(requester.id) };
}

/** JD-5: authorise changing a user's JD — Assign / Revise / Withdraw JDs, within the change scope above. */
async function assertCanAssignToUser(targetUserId: string, req: Request) {
  if (!hasPermission(req.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required.');
  if (!inScope(await jdChangeScope(req.user!), targetUserId)) {
    throw AppError.forbidden('You can assign, revise or withdraw Job Descriptions only for your direct reports. Changing other employees\' JDs needs "Assign / Revise / Withdraw All JDs".');
  }
}

/**
 * I4/I5: assign a JD to a user from a chosen template. The title/content/department
 * come from the (editable) request — the edited copy is stored on the JD instance and
 * never changes the template. Assigned directly as APPROVED (no separate review step),
 * e-signed (assign), and the user is notified to acknowledge. Does not obsolete other
 * JDs — a user may hold more than one active JD (B1).
 */
export async function checkExistingJDAssignment(userId: string, templateId: string, req: Request) {
  if (!hasPermission(req.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required.');
  await assertCanAssignToUser(userId, req);
  const rows = await prisma.jobDescription.findMany({
    where: { userId, sourceTemplateId: templateId, isDeleted: false },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  });
  const latest = rows.find((row) => row.status !== 'OBSOLETE') ?? rows[0];
  const existing = latest ? (await withWorkflow(await enrichJdsForDisplay([latest])))[0] : null;
  return { existing: existing ? { ...existing, userFullName: existing.employeeName } : null };
}

/** A stable UUID for the first assignment prevents concurrent duplicate v1 rows. */
function assignmentRootId(userId: string, templateId: string, version?: number): string {
  const hash = createHash('sha1').update(Buffer.from('d7dc7181b0924f15871d6189c647ed8f', 'hex')).update(JSON.stringify(version === undefined ? [userId, templateId] : [userId, templateId, version])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function assignJDFromTemplate(input: AssignJDFromTemplateInput, req: Request) {
  const user = await prisma.user.findFirst({ where: { id: input.userId, isDeleted: false } });
  if (!user) throw AppError.notFound('User not found');
  await assertCanAssignToUser(input.userId, req); // JD-5: direct-report / org-wide only
  const { existing } = await checkExistingJDAssignment(input.userId, input.templateId, req);
  if (existing) throw AppError.conflict('This employee already has this JD. Use Revise existing assignment to continue its version history.');
  const template = await prisma.jDTemplate.findFirst({ where: { id: input.templateId, isDeleted: false } });
  if (!template) throw AppError.notFound('Job-description template not found');

  // Controlled, direct assignment — two-component e-signature.
  await signFromRequest(req, 'User', input.userId, 'Approved');

  // Item 2: a newly assigned JD is a new controlled document → it starts at v1. The
  // version only advances when this JD is later revised (see updateJD), so the number
  // the employee sees reflects the JD's own revision history, not a running count of
  // how many JDs they have ever been assigned.
  auditContext.setActionOverride('CREATE');
  let jd;
  try {
    jd = await prisma.jobDescription.create({
      data: {
        id: assignmentRootId(input.userId, template.id),
        userId: input.userId,
        departmentId: input.departmentId ?? template.departmentId ?? user.departmentId,
        functionalRoleId: template.functionalRoleId,
        sourceTemplateId: template.id,
        title: input.title,
        content: DOMPurify.sanitize(input.content),
        version: 1,
        status: 'APPROVED',
        approvedBy: req.user!.id,
        approvedAt: new Date(),
        assignedBy: req.user!.id,
        assignedAt: new Date(),
        createdBy: req.user!.id,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw AppError.conflict('This JD was just assigned. Refresh and use Revise existing assignment.');
    }
    throw error;
  }
  await notifyJdDecision(input.userId, jd.title, 'assigned — please acknowledge');
  return jd;
}

/**
 * Assign a functional role and its initial JD. An existing employee/template pair
 * must be revised explicitly; other assigned JDs are never silently replaced.
 */
export async function assignFunctionalRole(userId: string, functionalRoleId: string, req: Request) {
  const user = await prisma.user.findFirst({ where: { id: userId, isDeleted: false } });
  if (!user) throw AppError.notFound('User not found');
  await assertCanAssignToUser(userId, req); // JD-5: direct-report / org-wide only
  const fr = await prisma.designationMaster.findFirst({ where: { id: functionalRoleId, isDeleted: false } });
  if (!fr) throw AppError.notFound('Functional role not found');

  const templates = await prisma.jDTemplate.findMany({ where: { functionalRoleId, isDeleted: false, isActive: true } });
  const template =
    templates.find((t) => t.departmentId === user.departmentId) ?? templates.find((t) => !t.departmentId) ?? templates[0];

  if (!template) {
    // Set the functional role but warn — a JD cannot be assigned without a template.
    await prisma.user.update({ where: { id: userId }, data: { designationId: functionalRoleId } });
    throw AppError.badRequest('Functional role set, but no JD template exists for it yet. Create a JD template for this functional role to assign a Job Description.');
  }

  const jd = await assignJDFromTemplate({
    userId, templateId: template.id, title: template.title, content: template.content,
    departmentId: template.departmentId ?? user.departmentId,
  }, req);
  await prisma.user.update({ where: { id: userId }, data: { designationId: functionalRoleId } });
  return jd;
}

/**
 * CR-50 / D-JD3: the JD's owner acknowledges it with the exact sentence plus a
 * secondary-password electronic signature. Records acknowledgedAt + the typed text
 * + the signature, and writes an ACKNOWLEDGE audit row.
 */
export async function acknowledgeJD(jdId: string, input: AcknowledgeJDInput, req: Request) {
  const jd = await getJD(jdId);
  if (jd.userId !== req.user!.id) throw AppError.forbidden('You can only respond to your own Job Description.');
  if (jd.acknowledgedAt) throw AppError.conflict('This Job Description has already been acknowledged.');
  // JD-2: only a live JD awaiting a response may be acknowledged/returned. A JD already
  // returned (REJECTED) or superseded (OBSOLETE) is locked — this prevents an employee
  // from re-acknowledging a JD they just rejected (a contradictory REJECTED+acknowledged
  // state) or acting on an obsolete version.
  if (jd.status !== 'APPROVED') {
    throw AppError.conflict('This Job Description is not awaiting your acknowledgement.');
  }

  const decision = input.decision ?? 'APPROVE';
  const comment = (input.comment ?? '').trim();
  const assignerId = jd.assignedBy ?? jd.approvedBy ?? jd.createdBy;

  // REJECT: the owner sends the JD back to the assigner with a required comment.
  if (decision === 'REJECT') {
    if (!comment) throw AppError.badRequest('Please add a comment explaining why you are returning the Job Description for correction.');
    const signatureId = await signFromRequest(req, 'JobDescription', jdId, 'Rejected');
    auditContext.setActionOverride('REJECT');
    const updated = await prisma.jobDescription.update({
      where: { id: jdId },
      data: { status: 'REJECTED', acknowledgementComment: comment, signatureId },
    });
    if (assignerId) await notifyJdDecision(assignerId, jd.title, `returned by the assignee — "${comment}"`);
    return updated;
  }

  // APPROVE: the owner ticks the acknowledgement sentence.
  if ((input.acknowledgementText ?? '').trim() !== JD_ACK_SENTENCE) {
    throw AppError.badRequest('Please tick the acknowledgement statement before submitting.');
  }
  const signatureId = await signFromRequest(req, 'JobDescription', jdId, 'Acknowledged');
  auditContext.setActionOverride('ACKNOWLEDGE');
  return prisma.jobDescription.update({
    where: { id: jdId },
    data: {
      acknowledgedAt: new Date(),
      acknowledgementText: (input.acknowledgementText ?? '').trim(),
      acknowledgementComment: comment || null,
      acknowledgementSignatureId: signatureId,
    },
  });
}

/**
 * Publish the next version of a live (assigned) JD: obsolete the current version so it
 * is preserved in the employee's version history, then create its successor linked via
 * `parentJdId`, left AWAITING acknowledgement (acknowledgedAt stays null). Shared by the
 * per-employee edit (updateJD) and the template-update fan-out (propagateTemplateUpdate).
 */
async function publishJdRevision(
  current: {
    id: string;
    userId: string;
    departmentId: string;
    roleId: string | null;
    functionalRoleId: string | null;
    sourceTemplateId: string | null;
    version: number | null;
    title: string;
    content: string;
  },
  changes: { title?: string; content?: string; departmentId?: string; functionalRoleId?: string | null; sourceTemplateId?: string | null },
  actorId: string,
  expectedStatus?: DocStatus,
) {
  return auditedTransaction(prisma, async (tx) => {
    const previous = await tx.jobDescription.findFirst({ where: { id: current.id, isDeleted: false } });
    if (!previous || previous.status === 'OBSOLETE' || (expectedStatus && previous.status !== expectedStatus)) {
      throw AppError.conflict('This JD changed. Refresh before issuing a revision.');
    }
    const family = jdFamily(await tx.jobDescription.findMany({ where: { userId: previous.userId } }), previous);
    const version = Math.max(previous.version, ...family.map((row) => row.version ?? 1)) + 1;
    const superseded = await tx.jobDescription.updateMany({
      where: { id: previous.id, updatedAt: previous.updatedAt, status: previous.status }, data: { status: 'OBSOLETE' },
    });
    if (superseded.count !== 1) throw AppError.conflict('This JD was just revised. Refresh and try again.');
    const issued = await tx.jobDescription.create({ data: {
      userId: previous.userId, departmentId: changes.departmentId ?? previous.departmentId, roleId: previous.roleId,
      functionalRoleId: changes.functionalRoleId !== undefined ? changes.functionalRoleId : previous.functionalRoleId,
      sourceTemplateId: changes.sourceTemplateId !== undefined ? changes.sourceTemplateId : previous.sourceTemplateId,
      title: changes.title ?? previous.title, content: changes.content !== undefined ? DOMPurify.sanitize(changes.content) : previous.content,
      ...(previous.sourceTemplateId ? { id: assignmentRootId(previous.userId, previous.sourceTemplateId, version) } : {}),
      version, status: 'APPROVED', approvedBy: actorId, approvedAt: new Date(),
      assignedBy: actorId, assignedAt: new Date(), parentJdId: previous.id, createdBy: actorId,
    } });
    return { result: issued, audits: [
      { action: 'UPDATE', entityType: 'JobDescription', entityId: previous.id, oldValue: previous, newValue: { ...previous, status: 'OBSOLETE' } },
      { action: 'CREATE', entityType: 'JobDescription', entityId: issued.id, newValue: issued },
    ] };
  });
}

/** Bulk issuance revises current awaiting, acknowledged and returned JDs within scope. */
async function propagateTemplateUpdate(
  template: { id: string; functionalRoleId: string | null; departmentId: string | null; title: string; content: string },
  req: Request,
) {
  // Only the JDs the editor may change: a template update never revises a JD they could
  // not revise by hand (View All JDs alone is not enough).
  const changeScope = await jdChangeScope(req.user!);
  const scope = changeScope.all ? {} : { userId: { in: changeScope.userIds } };
  const candidates = await prisma.jobDescription.findMany({ where: {
    isDeleted: false, status: { in: ['APPROVED', 'REJECTED'] }, sourceTemplateId: template.id, ...scope,
  } });
  const jds = (await withWorkflow(candidates)).filter((jd) =>
    jd.workflowStatus === 'AWAITING_ACKNOWLEDGEMENT' || jd.workflowStatus === 'ACKNOWLEDGED' || jd.workflowStatus === 'RETURNED',
  );
  let issuedCount = 0; let failedCount = 0; let notificationFailedCount = 0;
  for (const jd of jds) {
    try {
      const next = await publishJdRevision(jd, {
        title: template.title, content: template.content, functionalRoleId: template.functionalRoleId,
        departmentId: template.departmentId ?? jd.departmentId, sourceTemplateId: template.id,
      }, req.user!.id, jd.status);
      issuedCount++;
      try { await notifyJdDecision(jd.userId, next.title, `updated to v${next.version} — please acknowledge`, true); }
      catch { notificationFailedCount++; }
    } catch { failedCount++; }
  }
  return { issuedCount, failedCount, notificationFailedCount };
}

/**
 * Edit a job description. The route requires a reason for change and the edit is
 * e-signed. Obsolete JDs are part of the permanent record and stay locked.
 *
 * Item 2 — the JD version is a true revision lineage tied to edits, exactly like the
 * course model:
 *  - Editing a JD that is LIVE with the employee (status APPROVED — i.e. already
 *    assigned, whether or not it has been acknowledged yet) publishes a NEW version.
 *    The current copy is preserved (obsoleted, so it stays in the employee's version
 *    history), a fresh version is created and linked via `parentJdId`, the version
 *    number advances (v1 → v2 → …), the new version is left AWAITING ACKNOWLEDGEMENT
 *    (acknowledgedAt stays null), and the employee is notified to acknowledge it again.
 *    "My Job Description" always shows the latest non-obsolete version; older versions
 *    live in Version History.
 *  - Editing a JD still being authored (DRAFT / UNDER_REVIEW / REJECTED-in-review —
 *    never assigned to the employee) edits the same row in place; the version number
 *    does not advance.
 */
export async function reviseJDFromHistory(id: string, input: UpdateJDInput, req: Request) {
  const source = await getJD(id);
  if (!hasPermission(req.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required to issue a revision.');
  await assertCanAssignToUser(source.userId, req);
  if (source.status !== 'OBSOLETE') throw AppError.conflict('Select a historical JD to create a revision from.');
  if (!input.reasonForChange?.trim()) throw AppError.badRequest('A reason for the new revision is required.');
  await signFromRequest(req, 'JobDescription', id, 'Approved');
  let next;
  try {
    next = await auditedTransaction(prisma, async (tx) => {
      const records = await tx.jobDescription.findMany({ where: { userId: source.userId, isDeleted: false } });
      const historical = records.find((row) => row.id === source.id);
      if (!historical || historical.status !== 'OBSOLETE') throw AppError.conflict('This JD changed. Refresh and try again.');
      // Older same-template assignments predate parent links. Keep their numbering
      // together; unrelated templates remain separate documents.
      const family = jdFamily(records, source);
      const latest = [...family].sort((a, b) => (b.version ?? 1) - (a.version ?? 1) || b.createdAt.getTime() - a.createdAt.getTime())[0];
      // Compare-and-set also serializes two restorations of a withdrawn latest row.
      // It stays historical; it is never reactivated or given the restored content.
      const guarded = await tx.jobDescription.updateMany({
        where: { id: latest.id, updatedAt: latest.updatedAt },
        data: { status: 'OBSOLETE', updatedAt: new Date(Math.max(Date.now(), latest.updatedAt.getTime() + 1)) },
      });
      if (guarded.count !== 1) throw AppError.conflict('A newer JD revision was just issued. Refresh and try again.');
      const version = Math.max(...family.map((row) => row.version ?? 1)) + 1;
      const issued = await tx.jobDescription.create({ data: {
        ...(source.sourceTemplateId ? { id: assignmentRootId(source.userId, source.sourceTemplateId, version) } : {}),
        userId: source.userId, departmentId: input.departmentId ?? source.departmentId, roleId: source.roleId,
        functionalRoleId: input.functionalRoleId ?? source.functionalRoleId, sourceTemplateId: source.sourceTemplateId,
        title: input.title ?? source.title, content: DOMPurify.sanitize(input.content ?? source.content),
        version, parentJdId: latest.id,
        status: 'APPROVED', approvedBy: req.user!.id, approvedAt: new Date(), assignedBy: req.user!.id, assignedAt: new Date(), createdBy: req.user!.id,
      } });
      return { result: issued, audits: [
        ...(latest.status !== 'OBSOLETE' ? [{ action: 'UPDATE', entityType: 'JobDescription', entityId: latest.id, oldValue: latest, newValue: { ...latest, status: 'OBSOLETE' }, reasonForChange: input.reasonForChange }] : []),
        { action: 'CREATE', entityType: 'JobDescription', entityId: issued.id, newValue: { ...issued, restoredFromVersion: source.version ?? 1 }, reasonForChange: input.reasonForChange },
      ] };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2025', 'P2002'].includes(error.code)) {
      throw AppError.conflict('A newer JD revision was just issued. Refresh and try again.');
    }
    throw error;
  }
  await notifyJdDecision(next.userId, next.title, `issued as v${next.version} from historical v${source.version ?? 1} — please acknowledge`).catch(() => undefined);
  return next;
}

export async function updateJD(id: string, input: UpdateJDInput, req: Request) {
  const jd = await getJD(id);
  if (!hasPermission(req.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required to revise an assigned JD.');
  await assertCanAssignToUser(jd.userId, req);
  if (jd.status === 'OBSOLETE') {
    throw AppError.conflict('An obsolete job description cannot be edited.');
  }
  // "Ask approval before change" — every JD edit is a controlled, e-signed action.
  await signFromRequest(req, 'JobDescription', id, 'Approved');

  // An automatically prepared, never-issued draft is first assigned as v1.
  if (!jd.assignedAt && jd.status !== 'APPROVED') {
    const issued = await prisma.jobDescription.update({ where: { id, updatedAt: jd.updatedAt }, data: {
      title: input.title ?? jd.title, content: DOMPurify.sanitize(input.content ?? jd.content),
      departmentId: input.departmentId ?? jd.departmentId, functionalRoleId: input.functionalRoleId ?? jd.functionalRoleId,
      status: 'APPROVED', version: jd.version ?? 1, assignedBy: req.user!.id, assignedAt: new Date(), approvedBy: req.user!.id, approvedAt: new Date(),
    } });
    await notifyJdDecision(jd.userId, issued.title, 'assigned — please acknowledge');
    return issued;
  }

  // Versioned revision: the JD is live with the employee, so any change must be
  // (re-)acknowledged. Fires for an APPROVED (assigned) JD whether or not it was already
  // acknowledged, AND for a JD the employee RETURNED (status REJECTED but assigned) — so
  // JD-1: editing a rejected JD re-publishes a fresh version and re-sends it, giving the
  // assigner a real recovery path instead of a permanently stranded row.
  const next = await publishJdRevision(jd, {
    title: input.title, content: input.content, departmentId: input.departmentId, functionalRoleId: input.functionalRoleId,
  }, req.user!.id);
  await notifyJdDecision(jd.userId, next.title, `revised to v${next.version} — please acknowledge`);
  return next;
}

/**
 * Withdraw an issued JD. Legacy approval/reactivation requests are rejected;
 * employee acknowledgement/return uses its separate self-scoped endpoint.
 */
export async function transitionJD(id: string, input: JDTransitionInput, req: Request) {
  const jd = await getJD(id);

  // Old clients must never put a historical row back into service.
  if (input.action === 'REACTIVATE') throw AppError.conflict('Historical JDs cannot be reactivated. Create a new revision from this version instead.');
  if (!hasPermission(req.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required to change an assigned JD.');
  await assertCanAssignToUser(jd.userId, req);

  if (input.action !== 'OBSOLETE') throw AppError.conflict('The separate JD approval workflow is retired. Revise and issue the JD for employee acknowledgement.');

  switch (input.action) {
    case 'OBSOLETE': {
      if (jd.status === 'OBSOLETE') throw AppError.conflict('This JD is already historical.');
      // I1: deactivating (obsoleting) a JD is a controlled action requiring a
      // two-component electronic signature.
      const signatureId = await signFromRequest(req, 'JobDescription', id, 'Approved');
      auditContext.setActionOverride('UPDATE');
      const updated = await prisma.jobDescription.update({ where: { id }, data: { status: 'OBSOLETE', signatureId } });
      await notifyJdDecision(jd.userId, jd.title, 'withdrawn');
      return updated;
    }

    default:
      throw AppError.badRequest('Unsupported job-description transition.');
  }
}

/**
 * Pre-fill a new DRAFT job description from the master template for the
 * employee's department + role (used when an employee is transferred).
 */
export async function createFromTemplate(
  userId: string,
  departmentId: string,
  _roleId: string,
  createdBy: string,
  requester?: Request,
) {
  if (requester) {
    if (!hasPermission(requester.user!.permissions, 'jobDescription', 'assign')) throw AppError.forbidden('Assign JD permission is required.');
    await assertCanAssignToUser(userId, requester);
  }
  // D-JD1: templates are keyed by Functional Role (the user's designationId), not RBAC role.
  const user = await prisma.user.findFirst({ where: { id: userId, isDeleted: false } });
  const functionalRoleId = user?.designationId ?? null;
  if (!functionalRoleId) throw AppError.notFound('No functional role is set for this user.');
  const templates = await prisma.jDTemplate.findMany({ where: { functionalRoleId, isDeleted: false, isActive: true } });
  const template = templates.find((t) => t.departmentId === departmentId) ?? templates.find((t) => !t.departmentId) ?? templates[0];
  if (!template) throw AppError.notFound('No job-description template found for this functional role.');

  const previous = await prisma.jobDescription.findFirst({ where: { userId, sourceTemplateId: template.id, isDeleted: false }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] });
  if (previous) return previous;

  return prisma.jobDescription.create({
    data: {
      id: assignmentRootId(userId, template.id),
      userId,
      departmentId,
      functionalRoleId,
      sourceTemplateId: template.id,
      title: template.title,
      content: DOMPurify.sanitize(template.content),
      version: 1,
      status: 'DRAFT',
      createdBy,
    },
  });
}

/**
 * A user's JD version history (never filtered by isDeleted — permanent record).
 * With `onlyPrevious`, returns just the SUPERSEDED (obsolete) versions: the current
 * live version is shown in "My Job Description", so it must not also appear in the
 * Version History list (which should contain only prior versions).
 */
export async function getEmployeeJDHistory(userId: string, opts?: { onlyPrevious?: boolean }) {
  const jds = await prisma.jobDescription.findMany({
    where: { userId, ...(opts?.onlyPrevious ? { status: 'OBSOLETE' } : {}) },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  });
  // Enrich so a JD printed from Version History carries the same employee / department /
  // functional-role / approver details as one printed from "My Job Description".
  return withWorkflow(await enrichJdsForDisplay(jds));
}

// ---- JD templates -----------------------------------------------------------

async function templateNames<T extends { departmentId?: string | null; functionalRoleId?: string | null; version?: number | null }>(templates: T[]) {
  const departmentIds = [...new Set(templates.map((row) => row.departmentId).filter(Boolean) as string[])];
  const functionalRoleIds = [...new Set(templates.map((row) => row.functionalRoleId).filter(Boolean) as string[])];
  const [departments, roles] = await Promise.all([
    departmentIds.length ? prisma.department.findMany({ where: { id: { in: departmentIds } }, select: { id: true, name: true } }) : [],
    functionalRoleIds.length ? prisma.designationMaster.findMany({ where: { id: { in: functionalRoleIds } }, select: { id: true, displayName: true } }) : [],
  ]);
  const departmentById = new Map(departments.map((row) => [row.id, row.name]));
  const roleById = new Map(roles.map((row) => [row.id, row.displayName]));
  return templates.map((template) => ({ ...template, version: template.version ?? 1,
    departmentName: template.departmentId ? departmentById.get(template.departmentId) ?? 'Not specified' : 'Any department',
    functionalRoleName: template.functionalRoleId ? roleById.get(template.functionalRoleId) ?? 'Not specified' : 'Not specified',
  }));
}

export async function listTemplates(q: PaginationQuery) {
  const where: Prisma.JDTemplateWhereInput = {
    isDeleted: false,
    ...(q.includeInactive ? {} : { isActive: true }),
    ...(q.search ? { title: { contains: q.search, mode: 'insensitive' } } : {}),
  };
  const [data, total] = await Promise.all([
    prisma.jDTemplate.findMany({
      where,
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      orderBy: listOrderBy(q, ['title', 'version', 'createdAt'], 'createdAt', 'desc'),
    }),
    prisma.jDTemplate.count({ where }),
  ]);
  return { data: await templateNames(data), total, page: q.page, pageSize: q.pageSize };
}

/** L-J9: fetch a single JD template by id (the editor loads by id, not a capped list). */
export async function getTemplate(id: string) {
  const tpl = await prisma.jDTemplate.findFirst({ where: { id, isDeleted: false } });
  if (!tpl) throw AppError.notFound('Job-description template not found');
  return (await templateNames([tpl]))[0];
}

export async function createTemplate(input: JDTemplateInput, createdBy: string) {
  return prisma.jDTemplate.create({
    data: {
      functionalRoleId: input.functionalRoleId,
      departmentId: input.departmentId ?? null,
      title: input.title,
      content: DOMPurify.sanitize(input.content),
      version: 1,
      createdBy,
    },
  });
}

/**
 * CR-JD6: editing a master template is a controlled action — it requires a
 * two-component electronic signature plus a reason for change, and records an
 * explicit UPDATE audit action.
 */
export async function updateTemplate(id: string, input: UpdateJDTemplateInput, req: Request) {
  input = updateJDTemplateSchema.parse(input);
  if (!hasPermission(req.user!.permissions, 'jdTemplates', 'edit')) throw AppError.forbidden('Edit JD Templates permission is required.');
  if (input.saveMode === 'ISSUE_REVISIONS' && !hasPermission(req.user!.permissions, 'jobDescription', 'assign')) {
    throw AppError.forbidden('Assign / Revise / Withdraw JDs permission is also required to issue revisions.');
  }
  const template = await prisma.jDTemplate.findFirst({ where: { id, isDeleted: false } });
  if (!template) throw AppError.notFound('Job-description template not found');
  if (input.expectedVersion !== undefined && input.expectedVersion !== (template.version ?? 1)) throw AppError.conflict('This template changed. Reload it before saving.');
  await signFromRequest(req, 'JDTemplate', id, 'Approved');
  auditContext.setActionOverride('UPDATE');
  let updated;
  try {
    updated = await prisma.jDTemplate.update({
      where: { id, updatedAt: template.updatedAt },
      data: {
        functionalRoleId: input.functionalRoleId,
        departmentId: input.departmentId ?? null,
        title: input.title,
        content: DOMPurify.sanitize(input.content),
        version: (template.version ?? 1) + 1,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw AppError.conflict('This template changed. Reload it before saving.');
    throw error;
  }
  let issuance = { issuedCount: 0, failedCount: 0, notificationFailedCount: 0, issuanceError: false };
  if (input.saveMode === 'ISSUE_REVISIONS') {
    try { issuance = { ...await propagateTemplateUpdate(updated, req), issuanceError: false }; }
    catch { issuance.issuanceError = true; }
  }
  return { ...updated, ...issuance, propagatedCount: issuance.issuedCount, saveMode: input.saveMode };
}

export async function jdFormLookups(req: Request) {
  const perms = req.user!.permissions;
  if (!(hasPermission(perms, 'jdTemplates', 'create') || hasPermission(perms, 'jdTemplates', 'edit') || hasPermission(perms, 'jobDescription', 'assign'))) {
    throw AppError.forbidden('JD template or assignment permission is required.');
  }
  const [departments, functionalRoles] = await Promise.all([
    prisma.department.findMany({ where: { isDeleted: false, isActive: true }, select: { id: true, name: true } }),
    prisma.designationMaster.findMany({ where: { isDeleted: false, isActive: true }, select: { id: true, displayName: true } }),
  ]);
  return { departments, functionalRoles };
}

interface TemplateVersion {
  id: string; version: number; title: string; content: string;
  functionalRoleId: string | null; departmentId: string | null; updatedAt: Date;
}
/** Immutable audit snapshots preserve the exact body printed for each template version. */
export async function getTemplateHistory(id: string) {
  const template = await getTemplate(id);
  const rows = await prisma.auditTrail.findMany({ where: { entityType: 'JDTemplate', entityId: id }, orderBy: { timestamp: 'desc' } });
  const versions = new Map<number, TemplateVersion>();
  const add = (value: unknown, date: Date) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const snapshot = value as Record<string, unknown>;
    if (typeof snapshot.title !== 'string' || typeof snapshot.content !== 'string') return;
    const version = typeof snapshot.version === 'number' ? snapshot.version : 1;
    if (!Number.isInteger(version) || version < 1 || versions.has(version)) return;
    const stamp = snapshot.updatedAt ? new Date(String(snapshot.updatedAt)) : date;
    versions.set(version, {
      id, version, title: snapshot.title, content: snapshot.content,
      departmentId: typeof snapshot.departmentId === 'string' ? snapshot.departmentId : null,
      functionalRoleId: typeof snapshot.functionalRoleId === 'string' ? snapshot.functionalRoleId : null,
      updatedAt: Number.isNaN(stamp.getTime()) ? date : stamp,
    });
  };
  add(template, template.updatedAt);
  for (const row of rows) { add(row.newValue, row.timestamp); add(row.oldValue, row.timestamp); }
  return templateNames([...versions.values()].sort((a, b) => b.version - a.version));
}

export async function getTemplateForPrint(id: string, version: number | undefined, requester: JdRequester) {
  if (!hasPermission(requester.permissions as PermissionMatrix, 'jdTemplates', 'view')) throw AppError.forbidden('View JD Templates permission is required to print a template.');
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) throw AppError.badRequest('A valid template version is required.');
  const current = await getTemplate(id);
  const template = version === undefined || version === (current.version ?? 1)
    ? { ...current, version: current.version ?? 1 }
    : (await getTemplateHistory(id)).find((row) => row.version === version);
  if (!template) throw AppError.notFound('That template version was not found.');
  const [department, functionalRole] = await Promise.all([
    template.departmentId ? prisma.department.findFirst({ where: { id: template.departmentId }, select: { name: true } }) : null,
    template.functionalRoleId ? prisma.designationMaster.findFirst({ where: { id: template.functionalRoleId }, select: { displayName: true } }) : null,
  ]);
  return { ...template, departmentName: department?.name ?? 'Any department', functionalRoleName: functionalRole?.displayName ?? 'Not specified' };
}
