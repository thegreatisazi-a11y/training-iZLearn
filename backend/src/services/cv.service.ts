import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { AppError } from '../utils/response';
import type { AuthUser } from '../types';
import type { Request } from 'express';
import { hasOrgWideScope, directReportIds } from '../utils/accessScope';
import { hasPermission } from '../utils/permissions';
import { assertInTeamScope } from '../utils/dataScope';
import { signFromRequest } from './eSignature.service';
import { auditContext } from '../utils/auditContext';
import type { UpsertCvInput, ReviewCvInput, PaginationQuery } from '@izlearn/shared';
import { upsertCvSchema } from '@izlearn/shared';
import { notifyCvSubmitted, notifyCvReviewed } from './notification.service';

/**
 * CV module (CR-52 / D-CV1) — ONE live CV per user; history is preserved through
 * the audit trail (the CurriculumVitae model is audited). Visibility is enforced
 * server-side: a CV is readable by its owner, the owner's supervisor, or anyone granted
 * org-wide CV access — never by anyone else.
 */

/**
 * Org-wide CV access — "View All CVs" (cv:view_all) and nothing else. My Team org-wide
 * used to imply it, which made a My Team toggle silently grant every CV in the
 * organisation (docs/PERMISSIONS_V2.md).
 */
function isAdmin(user: AuthUser): boolean {
  return hasOrgWideScope(user.permissions, 'cv');
}

/** Another user's CV is reachable within the CV scope: View All CVs → anyone, View Team CVs → direct reports. */
async function assertCvInScope(targetUserId: string, requester: AuthUser, message: string) {
  const target = await prisma.user.findFirst({ where: { id: targetUserId, isDeleted: false }, select: { id: true } });
  if (!target) throw AppError.notFound('User not found');
  await assertInTeamScope(requester, 'cv', targetUserId, 'view', message);
}

/**
 * Whom the requester may REVIEW: everyone with "Review All CVs" (cv:review_all), otherwise
 * their direct reports — never themselves. Separate from what they may SEE: "View All CVs"
 * lets a supervisor read every CV while reviewing only their own team's.
 */
async function reviewableUserIds(requester: AuthUser): Promise<'all' | Set<string>> {
  if (!hasPermission(requester.permissions, 'cv', 'review')) return new Set();
  if (hasPermission(requester.permissions, 'cv', 'review_all')) return 'all';
  return new Set(await directReportIds(requester.id));
}
const canReviewIn = (scope: 'all' | Set<string>, userId: string, requester: AuthUser) =>
  userId !== requester.id && (scope === 'all' || scope.has(userId));

/** Read-only header pulled from the user record (name / code / functional role / dept). */
async function cvHeader(userId: string) {
  const u = await prisma.user.findFirst({ where: { id: userId, isDeleted: false } });
  if (!u) throw AppError.notFound('User not found');
  // #2: merge legacy single + array functional roles, resolve to names.
  const ids = Array.from(
    new Set([...(Array.isArray(u.designationIds) ? (u.designationIds as string[]) : []), ...(u.designationId ? [u.designationId] : [])].filter(Boolean)),
  );
  const [dept, frs, supervisor] = await Promise.all([
    prisma.department.findFirst({ where: { id: u.departmentId } }),
    ids.length ? prisma.designationMaster.findMany({ where: { id: { in: ids } } }) : Promise.resolve([]),
    u.supervisorId ? prisma.user.findFirst({ where: { id: u.supervisorId, isDeleted: false }, select: { fullName: true } }) : Promise.resolve(null),
  ]);
  const functionalRoleNames = frs.map((f) => f.displayName);
  return {
    userId: u.id,
    employeeName: u.fullName,
    employeeCode: u.employeeId,
    departmentName: dept?.name ?? null,
    functionalRole: functionalRoleNames.join(', ') || null,
    functionalRoles: functionalRoleNames,
    supervisorName: supervisor?.fullName ?? null,
  };
}

export async function getMyCV(userId: string) {
  const cv = await prisma.curriculumVitae.findFirst({ where: { userId, isDeleted: false } });
  const reviewer = cv?.reviewedBy ? await prisma.user.findFirst({ where: { id: cv.reviewedBy, isDeleted: false }, select: { fullName: true } }) : null;
  return { header: await cvHeader(userId), cv: cv ? { ...cv, reviewedByName: reviewer?.fullName ?? null } : null };
}

/**
 * Submitted CV version history. Draft edits keep the last submission's version number,
 * whose past states are preserved in the audit trail — each mutation stores a FULL CV
 * snapshot in newValue. Reconstruct one entry per version, newest first, so any older
 * version can be opened/viewed. Never replace a submitted snapshot with its later draft.
 */
export async function getMyCvHistory(userId: string) {
  const header = await cvHeader(userId);
  const cv = await prisma.curriculumVitae.findFirst({ where: { userId } });
  if (!cv) return { header, versions: [] as { version: number | null; updatedAt: Date; cv: unknown }[] };

  const rows = await prisma.auditTrail.findMany({
    where: { entityType: 'CurriculumVitae', entityId: cv.id },
    orderBy: { timestamp: 'desc' },
  });
  const versions: { version: number | null; updatedAt: Date; cv: unknown }[] = [];
  const seen = new Set<number>();
  const add = (value: unknown, timestamp: Date) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const snap = value as Record<string, unknown>;
    if (!['SUBMITTED', 'APPROVED', 'REJECTED'].includes(String(snap.status))) return;
    const v = typeof snap.version === 'number' ? snap.version : 1;
    if (v < 1 || seen.has(v)) return;
    seen.add(v);
    versions.push({ version: v, updatedAt: timestamp, cv: snap });
  };
  // Prefer the latest review state of the live submission when it is not a draft.
  add(cv, cv.updatedAt);
  for (const r of rows) {
    add(r.newValue, r.timestamp);
    // The first save of a new draft captures the previous submitted state here.
    const before = r.oldValue as Record<string, unknown> | null;
    const previousDate = before?.updatedAt ? new Date(String(before.updatedAt)) : r.timestamp;
    add(before, Number.isNaN(previousDate.getTime()) ? r.timestamp : previousDate);
  }
  versions.sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  return { header, versions };
}

export async function upsertMyCV(userId: string, input: UpsertCvInput) {
  // Validate here as well as at the route boundary (including direct service callers).
  input = upsertCvSchema.parse(input);
  const data = {
    languagesKnown: input.languagesKnown ?? null,
    languages: (input.languages ?? []) as Prisma.InputJsonValue,
    qualifications: (input.qualifications ?? []) as Prisma.InputJsonValue,
    currentRole: input.currentRole ?? null,
    currentTenureFrom: input.currentTenureFrom ?? null,
    currentTenureTo: input.currentTenureTo ?? null,
    currentResponsibilities: input.currentResponsibilities ?? null,
    experience: (input.experience ?? []) as Prisma.InputJsonValue,
    trainings: (input.trainings ?? []) as Prisma.InputJsonValue,
    publications: (input.publications ?? []) as Prisma.InputJsonValue,
    // S3: "Not Applicable" flags for the optional-content sections.
    experienceNotApplicable: !!input.experienceNotApplicable,
    trainingsNotApplicable: !!input.trainingsNotApplicable,
    publicationsNotApplicable: !!input.publicationsNotApplicable,
  };
  // Submitting sends it for supervisor review and
  // stamps submittedAt, clearing any prior review so the supervisor sees a fresh submission.
  const submitting = input.status === 'SUBMITTED';
  const review = submitting
    ? { status: 'SUBMITTED', submittedAt: new Date(), reviewedBy: null, reviewedAt: null, reviewComment: null }
    : { status: 'DRAFT', reviewedBy: null, reviewedAt: null, reviewComment: null };
  const existing = await prisma.curriculumVitae.findFirst({ where: { userId } });
  // No-op saves do not change status, history or timestamps. Sorting object keys keeps
  // JSON field ordering from turning an unchanged form into a new submission.
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
    return JSON.stringify(value) ?? 'null';
  };
  const changed = !existing || Object.entries(data).some(([key, value]) => canonical((existing as unknown as Record<string, unknown>)[key]) !== canonical(value));
  if (existing && !changed && (!submitting || existing.status === 'SUBMITTED')) return existing;

  // New drafts have no submitted version yet (0). Only submission advances the
  // version; retain existing version numbers without renumbering historical data.
  const version = existing ? (existing.version ?? 1) + (submitting ? 1 : 0) : submitting ? 1 : 0;
  let saved;
  try {
    saved = existing
      ? await prisma.curriculumVitae.update({ where: { id: existing.id, updatedAt: existing.updatedAt }, data: { ...data, ...review, version } })
      : await prisma.curriculumVitae.create({ data: { ...data, ...review, version, userId, createdBy: userId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2025', 'P2002'].includes(error.code)) {
      throw AppError.conflict('Your CV changed while saving. Refresh and try again.');
    }
    throw error;
  }
  // Notify the owner's supervisor only after a successful submission.
  if (submitting) await notifyCvSubmitted(userId).catch(() => undefined);
  return saved;
}

/**
 * Review of a submitted CV ("Review CV", cv:review on the route) within the CV scope.
 * Never your own CV; only a SUBMITTED CV can be decided; reject requires a comment
 * (schema-enforced). The decision is e-signed (21 CFR 11.10(e)) — before catalog v2 it
 * was unsigned and gated by "View Own CV".
 */
export async function reviewCV(targetUserId: string, input: ReviewCvInput, req: Request) {
  const requester = req.user!;
  if (targetUserId === requester.id) throw AppError.forbidden('You cannot review your own CV.');
  await assertCvInScope(targetUserId, requester, 'You may only review CVs within your CV scope.');
  if (!canReviewIn(await reviewableUserIds(requester), targetUserId, requester)) {
    throw AppError.forbidden('You can review only your direct reports\' CVs. Reviewing other employees\' CVs needs "Review All CVs".');
  }
  const cv = await prisma.curriculumVitae.findFirst({ where: { userId: targetUserId, isDeleted: false } });
  if (!cv) throw AppError.notFound('CV not found');
  if (cv.status !== 'SUBMITTED') throw AppError.conflict('Only a submitted CV can be reviewed.');
  await signFromRequest(req, 'CurriculumVitae', cv.id, input.decision === 'APPROVE' ? 'Approved' : 'Rejected');
  auditContext.setActionOverride(input.decision === 'APPROVE' ? 'APPROVE' : 'REJECT');
  const updated = await prisma.curriculumVitae.update({
    where: { id: cv.id },
    data: {
      status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      reviewedBy: requester.id,
      reviewedAt: new Date(),
      reviewComment: input.comment?.trim() || null,
    },
  });
  // Let the employee know the outcome (and any comment) of the review.
  await notifyCvReviewed(targetUserId, input.decision === 'APPROVE', input.comment).catch(() => undefined);
  return updated;
}

/** Visibility-gated read of another user's CV (owner / supervisor / admin only). */
export async function getUserCV(targetUserId: string, requester: AuthUser) {
  if (targetUserId !== requester.id) {
    await assertCvInScope(targetUserId, requester, 'You may only view your own CV or CVs within your CV scope.');
  }
  // canReview: whether the Approve / Reject controls apply to this CV for this viewer.
  return { ...(await getMyCV(targetUserId)), canReview: canReviewIn(await reviewableUserIds(requester), targetUserId, requester) };
}

/** Team CVs: View All CVs sees everyone; View Team CVs only direct reports (never yourself — that is My CV). */
export async function listTeamCVs(requester: AuthUser, q: PaginationQuery) {
  const where: Prisma.UserWhereInput = {
    isDeleted: false,
    ...(isAdmin(requester) ? { id: { not: requester.id } } : { supervisorId: requester.id }),
    ...(q.search
      ? { OR: [{ fullName: { contains: q.search, mode: 'insensitive' } }, { employeeId: { contains: q.search, mode: 'insensitive' } }] }
      : {}),
  };
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, skip: (q.page - 1) * q.pageSize, take: q.pageSize, orderBy: { fullName: 'asc' } }),
    prisma.user.count({ where }),
  ]);
  const ids = users.map((u) => u.id);
  const [cvs, depts, frs] = await Promise.all([
    ids.length ? prisma.curriculumVitae.findMany({ where: { userId: { in: ids }, isDeleted: false }, select: { userId: true, status: true } }) : Promise.resolve([]),
    prisma.department.findMany({ where: { id: { in: users.map((u) => u.departmentId) } } }),
    prisma.designationMaster.findMany({ where: { id: { in: users.map((u) => u.designationId).filter(Boolean) as string[] } } }),
  ]);
  const hasCv = new Set(cvs.map((c) => c.userId));
  const cvStatus = new Map(cvs.map((c) => [c.userId, c.status]));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const frName = new Map(frs.map((f) => [f.id, f.displayName]));
  const reviewable = await reviewableUserIds(requester);
  const data = users.map((u) => ({
    id: u.id,
    fullName: u.fullName,
    employeeId: u.employeeId,
    departmentName: deptName.get(u.departmentId) ?? null,
    functionalRole: u.designationId ? frName.get(u.designationId) ?? null : null,
    hasCv: hasCv.has(u.id),
    cvStatus: cvStatus.get(u.id) ?? null,
    canReview: canReviewIn(reviewable, u.id, requester),
  }));
  return { data, total, page: q.page, pageSize: q.pageSize };
}
