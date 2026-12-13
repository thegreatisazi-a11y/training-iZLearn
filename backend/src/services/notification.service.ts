import { prisma } from '../config/prisma';
import { logger } from '../config/logger';
import type { PermissionMatrix, PermissionAction } from '@izlearn/shared';
import { getConfig } from './systemConfig.service';
import { queueEmail } from './email.service';
import { renderEmail, EmailType } from '../utils/emailTemplates';
import { baseLayout, escape } from '../utils/emailTemplates/base';
import { getSetting } from './notificationSetting.service';
import { formatDate } from '../utils/dateUtils';
import { eligibleUserRequestApprovers } from './userRequestEligibility.service';

/** Replace {{var}} placeholders in a template string from the data map. */
function interpolate(tpl: string, data: Record<string, string | undefined>, html = false): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => html ? escape(data[k]) : data[k] ?? '');
}

/**
 * High-level notification helpers (Module 10). Each resolves recipients and
 * enqueues templated emails. Calls are best-effort by default. Bulk JD issuance
 * explicitly requests queue failures so it can report them after issuing the JD.
 */

interface Recipient {
  id?: string;
  fullName: string;
  email: string;
}

async function org(): Promise<string> {
  return (await getConfig('org.name')) || 'izLearn';
}

async function userRecipient(userId: string): Promise<Recipient | null> {
  const u = await prisma.user.findFirst({ where: { id: userId, isDeleted: false } });
  if (!u || !u.email) return null;
  return { id: u.id, fullName: u.fullName, email: u.email };
}

async function usersWithPermission(module: string, action: string): Promise<Recipient[]> {
  const roles = await prisma.role.findMany({ where: { isActive: true, isDeleted: false } });
  const roleIds = roles
    .filter((r) => {
      const m = (r.permissions as PermissionMatrix as Record<string, Record<string, boolean>>)[module];
      return m?.[action] === true;
    })
    .map((r) => r.id);
  if (!roleIds.length) return [];
  const userRoles = await prisma.userRole.findMany({ where: { roleId: { in: roleIds }, isActive: true } });
  const userIds = Array.from(new Set(userRoles.map((ur) => ur.userId)));
  const users = await prisma.user.findMany({ where: { id: { in: userIds }, isActive: true, isDeleted: false } });
  return users.filter((u) => u.email).map((u) => ({ id: u.id, fullName: u.fullName, email: u.email as string }));
}

/**
 * Everyone who could act on a blocked assessment for this learner — the same rule as
 * unblockAssignment: a role granting Assessments → "Unblock / Grant retake" (`approve`)
 * whose scope reaches the learner (`view_all`, or `view_others` when the learner is their
 * direct report), and never the learner themselves. Checked per role, because a user acts
 * through one active role at a time.
 */
export async function assessmentUnblockers(traineeId: string): Promise<Recipient[]> {
  const trainee = await prisma.user.findFirst({ where: { id: traineeId }, select: { supervisorId: true } });
  const roles = await prisma.role.findMany({ where: { isActive: true, isDeleted: false } });
  const orgWide: string[] = [];
  const directReportsOnly: string[] = [];
  for (const r of roles) {
    const m = (r.permissions as Record<string, Record<string, boolean>> | null)?.assessments;
    if (m?.approve !== true) continue;
    if (m.view_all === true) orgWide.push(r.id);
    else if (m.view_others === true) directReportsOnly.push(r.id);
  }
  if (!orgWide.length && !directReportsOnly.length) return [];
  const userRoles = await prisma.userRole.findMany({ where: { roleId: { in: [...orgWide, ...directReportsOnly] }, isActive: true } });
  const ids = new Set<string>();
  for (const ur of userRoles) {
    if (ur.userId === traineeId) continue;
    if (orgWide.includes(ur.roleId) || (trainee?.supervisorId && ur.userId === trainee.supervisorId)) ids.add(ur.userId);
  }
  if (!ids.size) return [];
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] }, isActive: true, isDeleted: false } });
  return users.filter((u) => u.email).map((u) => ({ id: u.id, fullName: u.fullName, email: u.email as string }));
}

async function departmentHeads(departmentId: string): Promise<Recipient[]> {
  const all = await usersWithPermission('jobDescription', 'assign');
  if (!all.length || !departmentId) return all;
  const ids = all.map((r) => r.id!).filter(Boolean);
  const users = await prisma.user.findMany({ where: { id: { in: ids }, departmentId } });
  const allowed = new Set(users.map((u) => u.id));
  return all.filter((r) => r.id && allowed.has(r.id));
}

/** UR-42: Resolve the direct line manager (supervisor) for a user if set and has an email. */
async function supervisorRecipient(userId: string): Promise<Recipient | null> {
  const user = await prisma.user.findFirst({ where: { id: userId, isDeleted: false }, select: { supervisorId: true } });
  if (!user?.supervisorId) return null;
  return userRecipient(user.supervisorId);
}

async function send(type: EmailType, recipient: Recipient | null, data: Record<string, string | undefined>, throwOnFailure = false) {
  if (!recipient) return;
  try {
    const orgName = await org();
    const full = { ...data, orgName, userName: data.userName ?? recipient.fullName };
    // Module 10: respect the admin-configured notification settings.
    const setting = await getSetting(type).catch(() => null);
    if (setting && setting.enabled === false) return; // disabled by admin — do not send.

    const def = renderEmail(type, orgName, full);
    // Subject/body overrides (with {{variable}} interpolation); fall back to defaults.
    const subject = setting?.subject ? interpolate(setting.subject, full) : def.subject;
    const html = setting?.bodyHtml
      ? baseLayout({ orgName, title: subject, bodyHtml: interpolate(setting.bodyHtml, full, true) })
      : def.html;
    await queueEmail({ userId: recipient.id, toEmail: recipient.email, type, subject, html });
  } catch (e) {
    logger.error(`Notification ${type} failed`, { e: (e as Error).message });
    if (throwOnFailure) throw e;
  }
}

async function topicInfo(topicId: string) {
  const t = await prisma.trainingTopic.findUnique({ where: { id: topicId } });
  return { title: t?.title ?? 'Training', code: t?.topicCode ?? '' };
}

// ---- Public notification API ------------------------------------------------

export async function notifyTrainingAssigned(userId: string, topicId: string, dueDate?: Date | null) {
  const r = await userRecipient(userId);
  const t = await topicInfo(topicId);
  const data = { topicTitle: t.title, topicCode: t.code, dueDate: dueDate ? formatDate(dueDate) : 'Not set' };
  await send('trainingAssigned', r, data);
  // UR-42: also notify the direct line manager / supervisor so they are aware of assigned trainings
  const supervisor = await supervisorRecipient(userId);
  if (supervisor && supervisor.email !== r?.email) {
    await send('trainingAssigned', supervisor, { ...data, userName: `${r?.fullName ?? ''} (your direct report)` });
  }
}

export async function notifyTrainingDue(userId: string, topicId: string, dueDate: Date) {
  const t = await topicInfo(topicId);
  const trainee = await userRecipient(userId);
  await send('trainingDue', trainee, { topicTitle: t.title, dueDate: formatDate(dueDate) });
  for (const r of [...(await usersWithPermission('scheduling', 'assign')), ...(await departmentHeads((await prisma.user.findUnique({ where: { id: userId } }))?.departmentId ?? ''))]) {
    await send('trainingDue', r, { topicTitle: t.title, dueDate: formatDate(dueDate), userName: trainee?.fullName });
  }
}

export async function notifyTrainingOverdue(userId: string, topicId: string, dueDate: Date) {
  const t = await topicInfo(topicId);
  const trainee = await userRecipient(userId);
  await send('trainingOverdue', trainee, { topicTitle: t.title, dueDate: formatDate(dueDate) });
  for (const r of await usersWithPermission('scheduling', 'assign')) {
    await send('trainingOverdue', r, { topicTitle: t.title, dueDate: formatDate(dueDate), userName: trainee?.fullName });
  }
  // UR-42: notify supervisor on overdue (high visibility)
  const supervisor = await supervisorRecipient(userId);
  if (supervisor && supervisor.email !== trainee?.email) {
    await send('trainingOverdue', supervisor, { topicTitle: t.title, dueDate: formatDate(dueDate), userName: `${trainee?.fullName ?? ''} (your direct report)` });
  }
}

/**
 * 7.5: notify everyone with an active assignment to a course that the course has
 * been revised (and their supervisors, matching the trainingAssigned pattern).
 * Best-effort — never throws.
 */
export async function notifyCourseRevised(topicId: string, reason?: string | null) {
  try {
    const t = await topicInfo(topicId);
    const assignments = await prisma.trainingAssignment.findMany({
      where: { topicId, isDeleted: false, status: { in: ['PENDING', 'IN_PROGRESS', 'OVERDUE', 'COMPLETED'] } },
      select: { userId: true },
    });
    const userIds = Array.from(new Set(assignments.map((a) => a.userId)));
    for (const uid of userIds) {
      const r = await userRecipient(uid);
      const data = { topicTitle: t.title, topicCode: t.code, reason: reason ?? undefined };
      await send('courseRevised', r, data);
      const supervisor = await supervisorRecipient(uid);
      if (supervisor && supervisor.email !== r?.email) {
        await send('courseRevised', supervisor, { ...data, userName: `${r?.fullName ?? ''} (your direct report)` });
      }
    }
  } catch (e) {
    logger.error('notifyCourseRevised failed', { e: (e as Error).message });
  }
}

export async function notifyRefresherDue(userId: string, topicId: string, dueDate: Date) {
  const t = await topicInfo(topicId);
  const trainee = await userRecipient(userId);
  await send('refresherDue', trainee, { topicTitle: t.title, dueDate: formatDate(dueDate) });
  for (const r of await usersWithPermission('scheduling', 'assign')) {
    await send('refresherDue', r, { topicTitle: t.title, dueDate: formatDate(dueDate), userName: trainee?.fullName });
  }
}

export async function notifyAssessmentBlocked(userId: string, topicId: string) {
  const t = await topicInfo(topicId);
  const trainee = await userRecipient(userId);
  await send('assessmentBlocked', trainee, { topicTitle: t.title });
  // Only people who can actually unblock this learner (Scheduling → Assign holders cannot).
  for (const r of await assessmentUnblockers(userId)) {
    await send('assessmentBlocked', r, { topicTitle: t.title, userName: trainee?.fullName });
  }
}

/** Notify the trainee's direct supervisor that a retake has been requested. */
export async function notifyRetakeRequested(traineeUserId: string, topicId: string, justification: string) {
  const t = await topicInfo(topicId);
  const supervisor = await supervisorRecipient(traineeUserId);
  const trainee = await userRecipient(traineeUserId);
  await send('retakeRequested', supervisor, { topicTitle: t.title, userName: trainee?.fullName, justification });
}

/** Notify the trainee of the supervisor's decision on their retake request. */
export async function notifyRetakeDecision(traineeUserId: string, topicId: string, approved: boolean, remarks?: string | null) {
  const t = await topicInfo(topicId);
  const trainee = await userRecipient(traineeUserId);
  await send('retakeDecision', trainee, { topicTitle: t.title, decision: approved ? 'approved' : 'rejected', remarks: remarks ?? undefined });
}

/** Notify the owner's supervisor that a CV has been submitted for review. */
export async function notifyCvSubmitted(ownerUserId: string) {
  const supervisor = await supervisorRecipient(ownerUserId);
  const owner = await userRecipient(ownerUserId);
  await send('cvSubmitted', supervisor, { userName: owner?.fullName });
}

/** Notify the employee that their submitted CV was approved/rejected. */
export async function notifyCvReviewed(ownerUserId: string, approved: boolean, comment?: string | null) {
  const owner = await userRecipient(ownerUserId);
  await send('cvReviewed', owner, { decision: approved ? 'approved' : 'rejected', remarks: comment ?? undefined });
}

export async function notifyUserRequestSubmitted(fullName: string, employeeId: string, requestedById: string, roleIds: string[]) {
  try {
    const requester = requestedById === 'SYSTEM' ? null : await prisma.user.findUnique({
      where: { id: requestedById }, select: { fullName: true, windowsUsername: true },
    });
    const requestedBy = requestedById === 'SYSTEM' ? 'System' : requester?.fullName?.trim() || requester?.windowsUsername || 'Unknown requester';
    const recipients = await eligibleUserRequestApprovers(roleIds);
    if (!recipients.length) logger.warn('User request submitted without an eligible approver email recipient. Review active approver permissions and email addresses.');
    for (const recipient of recipients) {
      await send('userRequestSubmitted', recipient, { fullName, employeeId, requestedBy });
    }
  } catch (error) {
    logger.error('User request submitted notification failed', { error: (error as Error).message });
  }
}

export async function notifyUserRequestDecision(
  userId: string | null,
  email: string | null,
  decision: string,
  remarks?: string,
  requestedByUserId?: string | null,
  tempPassword?: string,
) {
  // The approved user's welcome email has its own setting; never send credentials
  // through the requester's decision notification.
  let r: Recipient | null = userId ? await userRecipient(userId) : null;
  if (!r && email) r = { fullName: 'User', email };
  if (decision === 'APPROVE' && userId) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { windowsUsername: true } });
    await send('accountCreated', r, { username: user?.windowsUsername, tempPassword });
  }

  // The requester's decision is independent, including when both mailboxes match.
  if (requestedByUserId) {
    const requestor = await userRecipient(requestedByUserId);
    if (requestor) {
      await send('userRequestDecision', requestor, { decision, remarks });
    }
  }
}

export async function notifyPasswordReset(userId: string, tempPassword: string) {
  const r = await userRecipient(userId);
  await send('passwordReset', r, { tempPassword });
}

export async function notifyJdPendingApproval(departmentId: string, title: string) {
  for (const r of await departmentHeads(departmentId)) {
    await send('jdPendingApproval', r, { title });
  }
}

export async function notifyJdDecision(userId: string, title: string, decision: string, throwOnFailure = false) {
  await send('jdDecision', await userRecipient(userId), { title, decision }, throwOnFailure);
}

export async function notifySessionTerminated(userId: string, deviceInfo: string) {
  await send('sessionTerminated', await userRecipient(userId), { deviceInfo });
}

export async function notifyScheduleCreated(traineeIds: string[], topicId: string, scheduledDate: Date, venue?: string | null) {
  const t = await topicInfo(topicId);
  for (const id of traineeIds) {
    await send('scheduleCreated', await userRecipient(id), { topicTitle: t.title, scheduledDate: formatDate(scheduledDate), venue: venue ?? 'TBD' });
  }
}

export async function notifyAnnouncement(announcementId: string) {
  const a = await prisma.announcement.findUnique({ where: { id: announcementId } });
  if (!a) return;
  const targetRoles = (a.targetRoles as string[]) ?? [];
  let users: Recipient[];
  if (!targetRoles.length) {
    const all = await prisma.user.findMany({ where: { isActive: true, isDeleted: false } });
    users = all.filter((u) => u.email).map((u) => ({ id: u.id, fullName: u.fullName, email: u.email as string }));
  } else {
    const userRoles = await prisma.userRole.findMany({ where: { roleId: { in: targetRoles }, isActive: true } });
    const ids = Array.from(new Set(userRoles.map((ur) => ur.userId)));
    const list = await prisma.user.findMany({ where: { id: { in: ids }, isActive: true, isDeleted: false } });
    users = list.filter((u) => u.email).map((u) => ({ id: u.id, fullName: u.fullName, email: u.email as string }));
  }
  for (const r of users) await send('announcement', r, { title: a.title, content: a.content });
}
