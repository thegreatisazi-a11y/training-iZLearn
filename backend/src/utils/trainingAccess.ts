import type { AssignmentStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { AppError } from './response';
import { getBool } from '../services/systemConfig.service';

/** Assignments the learner still has to do — the ones that make a course "assigned now". */
export const OPEN_ASSIGNMENT_STATUSES: AssignmentStatus[] = ['PENDING', 'IN_PROGRESS', 'OVERDUE', 'BLOCKED'];

/**
 * The assignment id a learner sent with a start or acknowledgement, checked to be THEIR
 * assignment for THIS course. It used to be used as sent: a learner could pass anyone's
 * assignment id and have it set IN_PROGRESS, BLOCKED or COMPLETED.
 */
export async function ownAssignmentId(userId: string, topicId: string, assignmentId?: string): Promise<string | undefined> {
  if (!assignmentId) return undefined;
  const own = await prisma.trainingAssignment.findFirst({
    where: { id: assignmentId, userId, topicId, isDeleted: false },
    select: { id: true },
  });
  if (!own) throw AppError.notFound('Training assignment not found.');
  return own.id;
}

/**
 * System Configuration → Assessments → Require an assignment. When on, a learner may take
 * the assessment or complete a reading-only course only while the course is assigned to
 * them now — a COMPLETED or WAIVED assignment from earlier does not count (it used to).
 */
export async function assertAssignedIfRequired(userId: string, topicId: string): Promise<void> {
  if (!(await getBool('assessment.require_assignment', false))) return;
  const open = await prisma.trainingAssignment.count({
    where: { userId, topicId, isDeleted: false, status: { in: OPEN_ASSIGNMENT_STATUSES } },
  });
  if (!open) throw AppError.forbidden('This training is only accessible while it is assigned to you.');
}

/**
 * System Configuration → Training Material → Lock material after completion. Locked when
 * the learner has completed the course and has no open assignment for it. A refresher or
 * a new version creates a new open assignment, which re-opens the material — the old rule
 * ("any COMPLETED assignment") kept it locked exactly when the learner had to re-read it.
 */
export async function materialLockedForUser(userId: string, topicId: string): Promise<boolean> {
  if (!(await getBool('material.lock_after_completion', false))) return false;
  const rows = await prisma.trainingAssignment.findMany({
    where: { userId, topicId, isDeleted: false, status: { in: ['COMPLETED', ...OPEN_ASSIGNMENT_STATUSES] } },
    select: { status: true },
  });
  return rows.some((r) => r.status === 'COMPLETED') && !rows.some((r) => OPEN_ASSIGNMENT_STATUSES.includes(r.status));
}
