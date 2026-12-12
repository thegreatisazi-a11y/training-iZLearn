import type { AuthUser } from '../types';
import type { ExportTable } from '../utils/exportTable';
import { MATERIAL_STATUS_LABELS, materialStatus, parseMaterialStatusFilter } from '@izlearn/shared';
import { AppError } from '../utils/response';
import { formatDate, formatDateTime } from '../utils/dateUtils';
import { schedulingScope } from '../utils/schedulingScope';
import * as schedules from './schedule.service';
import * as attendance from './attendance.service';
import * as feedback from './feedback.service';
import * as announcements from './announcement.service';
import * as history from './topicVersionHistory.service';
import * as topics from './trainingTopic.service';
import * as assessments from './assessment.service';
import * as materials from './trainingMaterial.service';
import * as certificates from './certificate.service';
import { prisma } from '../config/prisma';
import { hasAnyPermission, hasPermission } from '../utils/permissions';

/** Same rule as trainingMaterial.controller canManageMaterials: managers see every version. */
const managesMaterials = (p: AuthUser['permissions']) =>
  hasAnyPermission(p, 'materialManagement', ['create', 'edit', 'archive']) ||
  hasAnyPermission(p, 'courseManagement', ['create', 'edit', 'clone', 'approve', 'archive']);

export type PermissionTableType = 'schedules' | 'ojt' | 'offline' | 'attendance' | 'feedback' | 'announcements' | 'version-history' | 'assessments' | 'materials' | 'certificates' | 'master-data';
export const TABLE_PERMISSIONS: Record<PermissionTableType, string> = {
  schedules: 'scheduling', ojt: 'scheduling', offline: 'scheduling',
  attendance: 'attendance', feedback: 'feedback', announcements: 'announcements',
  'version-history': 'topicVersionHistory',
  assessments: 'assessments',
  materials: 'materialManagement', certificates: 'certificates', 'master-data': 'masterSetup',
};

const q = { page: 1, pageSize: 100000, sortDir: 'desc' as const, includeInactive: false };
const name = (number: unknown, title: unknown) => [number, title].filter(Boolean).join(' – ') || '—';

/** Build both exports and printed PDFs from the same server-side, scoped data. */
export async function buildPermissionTable(type: PermissionTableType, requester: AuthUser, params: Record<string, string | undefined>): Promise<ExportTable> {
  if (type === 'master-data') {
    const [locations, departments, roles, trainingTypes, documentTypes] = await Promise.all([
      prisma.location.findMany({ where: { isDeleted: false } }),
      prisma.department.findMany({ where: { isDeleted: false } }),
      prisma.designationMaster.findMany({ where: { isDeleted: false } }),
      prisma.trainingTypeMaster.findMany({ where: { isDeleted: false } }),
      prisma.documentTypeMaster.findMany({ where: { isDeleted: false } }),
    ]);
    const locationNames = new Map(locations.map((r) => [r.id, r.name]));
    const entry = (typeName: string, displayName: string, code: string, detail: string, active: boolean) =>
      ({ type: typeName, name: displayName, code, detail, status: active ? 'Active' : 'Inactive' });
    return { title: 'Master Data', columns: [
      { key: 'type', header: 'Type' }, { key: 'name', header: 'Name' }, { key: 'code', header: 'Code' },
      { key: 'detail', header: 'Description / Location' }, { key: 'status', header: 'Status' },
    ], rows: [
      ...locations.map((r) => entry('Location', r.name, '', r.description ?? '', r.isActive)),
      ...departments.map((r) => entry('Department', r.name, '', locationNames.get(r.locationId) ?? '—', r.isActive)),
      ...roles.map((r) => entry('Functional role', r.displayName, r.code, r.description ?? '', r.isActive)),
      ...trainingTypes.map((r) => entry('Training type', r.displayName, r.code, r.description ?? '', r.isActive)),
      ...documentTypes.map((r) => entry('Document type', r.displayName, r.code, r.description ?? '', r.isActive)),
    ] };
  }
  if (type === 'materials') {
    const result = await materials.listMaterials({ ...q, search: params.search, fileType: params.fileType,
      // Decided on the server, never by the query string: a learner only ever gets current files.
      topicId: params.topicId, onlyCurrent: !managesMaterials(requester.permissions) || params.onlyCurrent === 'true',
      status: parseMaterialStatusFilter(params.status) });
    return { title: 'Material Library', columns: [
      { key: 'file', header: 'File' }, { key: 'type', header: 'Type' }, { key: 'version', header: 'Version' },
      { key: 'status', header: 'Status' }, { key: 'uploaded', header: 'Uploaded' },
    ], rows: result.data.map((r) => ({ file: r.originalFileName, type: r.fileType, version: r.version,
      status: MATERIAL_STATUS_LABELS[materialStatus(r)], uploaded: formatDateTime(r.createdAt) })) };
  }
  if (type === 'certificates') {
    const own = await certificates.listCertificates({ userId: requester.id });
    const others = hasAnyPermission(requester.permissions, 'certificates', ['view_others', 'view_all'])
      ? await certificates.listOtherCertificates(requester) : [];
    const rows = [...own.map((r) => ({ ...r, employee: requester.fullName })),
      ...others.map((r) => ({ ...r, employee: r.userFullName ?? '—' }))];
    return { title: 'Certificates', columns: [
      { key: 'employee', header: 'Employee' }, { key: 'number', header: 'Certificate No.' },
      { key: 'course', header: 'Course' }, { key: 'type', header: 'Type' }, { key: 'issued', header: 'Issued' },
    ], rows: rows.map((r) => ({ employee: r.employee, number: r.certificateNumber,
      course: name(r.topicNumber, r.topicTitle), type: r.certificateType, issued: formatDate(r.issuedAt) })) };
  }
  if (type === 'assessments') {
    const own = await assessments.listAttempts({ userId: requester.id });
    // listManagedAttempts applies the scope (direct reports, or everyone with View All Attempts).
    const managed = hasAnyPermission(requester.permissions, 'assessments', ['view_others', 'view_all'])
      ? await assessments.listManagedAttempts(requester, {}) : [];
    const rows = [...own.map((r) => ({ ...r, employee: requester.fullName })),
      ...managed.map((r) => ({ ...r, employee: r.userFullName ?? '—' }))];
    return { title: 'Assessment Attempts', columns: [
      { key: 'employee', header: 'Employee' }, { key: 'course', header: 'Course' },
      { key: 'attempt', header: 'Attempt' }, { key: 'score', header: 'Score (%)' },
      { key: 'result', header: 'Result' }, { key: 'completed', header: 'Completed' },
    ], rows: rows.map((r) => ({ employee: r.employee, course: name(r.topicNumber, r.topicTitle),
      attempt: r.attemptNumber, score: r.score ?? '—', result: r.completedAt ? (r.isPassed ? 'Passed' : 'Failed') : 'In progress',
      completed: r.completedAt ? formatDateTime(r.completedAt) : '—' })) };
  }
  if (type === 'schedules') {
    const result = await schedules.listSchedules(q, { scope: await schedulingScope(requester), status: params.status });
    return { title: 'Training Schedules', columns: [
      { key: 'course', header: 'Course' }, { key: 'trainer', header: 'Trainer' },
      { key: 'date', header: 'Scheduled' }, { key: 'type', header: 'Type' },
      { key: 'venue', header: 'Venue' }, { key: 'status', header: 'Status' },
    ], rows: result.data.map((r) => ({ course: name(r.topicNumber, r.topicTitle), trainer: r.trainerName ?? '—', date: formatDateTime(r.scheduledDate), type: r.trainingType, venue: r.venue ?? '—', status: r.status })) };
  }
  if (type === 'ojt') {
    const result = await schedules.listOjtRecords(q, { scope: await schedulingScope(requester), topicId: params.topicId });
    return { title: 'OJT Records', columns: [
      { key: 'course', header: 'Course' }, { key: 'trainee', header: 'Trainee' },
      { key: 'evaluator', header: 'Evaluator' }, { key: 'date', header: 'Date' },
      { key: 'score', header: 'Score' }, { key: 'content', header: 'Content' },
    ], rows: result.data.map((r) => ({ course: name(r.topicNumber, r.topicTitle), trainee: r.userFullName ?? '—', evaluator: r.evaluatorName ?? '—', date: formatDate(r.evaluationDate), score: r.evaluationScore, content: r.content ?? '' })) };
  }
  if (type === 'offline') {
    const result = await schedules.listOfflineRecords(q, { scope: await schedulingScope(requester), topicId: params.topicId });
    return { title: 'Offline Training Records', columns: [
      { key: 'course', header: 'Course' }, { key: 'trainer', header: 'Trainer' },
      { key: 'date', header: 'Date' }, { key: 'venue', header: 'Venue' },
      { key: 'duration', header: 'Duration (minutes)' }, { key: 'trainees', header: 'Visible trainees' },
    ], rows: result.data.map((r) => ({ course: name(r.topicNumber, r.topicTitle), trainer: r.trainerName, date: formatDate(r.trainingDate), venue: r.venue, duration: r.durationMinutes, trainees: Array.isArray(r.traineeIds) ? r.traineeIds.length : 0 })) };
  }
  if (type === 'attendance') {
    if (!params.scheduleId) throw AppError.badRequest('scheduleId is required');
    const scope = await schedulingScope(requester);
    await schedules.getSchedule(params.scheduleId, scope);
    const rows = await attendance.listAttendance(params.scheduleId, scope.all ? undefined : scope.userIds);
    return { title: 'Attendance', columns: [
      { key: 'employee', header: 'Employee' }, { key: 'employeeId', header: 'Employee ID' },
      { key: 'status', header: 'Status' }, { key: 'markedAt', header: 'Marked at' },
    ], rows: rows.map((r) => ({ employee: r.userFullName ?? '—', employeeId: r.employeeId ?? '—', status: r.status, markedAt: formatDateTime(r.markedAt) })) };
  }
  if (type === 'feedback') {
    const result = await feedback.listForms({ ...q, includeInactive: params.includeInactive === 'true', topicId: params.topicId });
    return { title: 'Feedback Forms', columns: [
      { key: 'title', header: 'Form' }, { key: 'course', header: 'Course' },
      { key: 'active', header: 'Status' }, { key: 'createdAt', header: 'Created' },
    ], rows: result.data.map((r) => ({ title: r.title, course: name(r.topicNumber, r.topicTitle), active: r.isActive ? 'Active' : 'Inactive', createdAt: formatDateTime(r.createdAt) })) };
  }
  if (type === 'announcements') {
    const result = await announcements.listAnnouncements({ ...q, includeInactive: true, search: params.search });
    return { title: 'Announcements', columns: [
      { key: 'title', header: 'Title' }, { key: 'content', header: 'Content' },
      { key: 'active', header: 'Status' }, { key: 'createdAt', header: 'Created' },
      { key: 'expiresAt', header: 'Expires' },
    ], rows: result.data.map((r) => ({ title: r.title, content: r.content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), active: r.isActive ? 'Active' : 'Inactive', createdAt: formatDateTime(r.createdAt), expiresAt: r.expiresAt ? formatDateTime(r.expiresAt) : '—' })) };
  }
  if (!params.topicId) throw AppError.badRequest('topicId is required');
  await topics.getTopic(params.topicId, hasAnyPermission(requester.permissions, 'courseManagement', ['create', 'edit', 'clone', 'approve', 'archive']));
  const result = await history.listVersionHistory(params.topicId, q);
  return { title: 'Course Version History', columns: [
    { key: 'version', header: 'Version' }, { key: 'changedAt', header: 'Changed' },
    { key: 'reason', header: 'Reason' }, { key: 'note', header: 'Note' },
    { key: 'materials', header: 'Files' }, { key: 'questions', header: 'Questions' },
  ], rows: result.data.map((r) => ({
    version: r.version, changedAt: formatDateTime(r.changedAt), reason: r.reason ?? '—', note: r.note ?? '—',
    materials: Array.isArray(r.materialsSnapshot) ? r.materialsSnapshot.map((item) =>
      item && typeof item === 'object' && !Array.isArray(item) && typeof item.originalFileName === 'string'
        ? item.originalFileName : '').filter(Boolean).join('; ') : '',
    questions: Array.isArray(r.questionsSnapshot) ? r.questionsSnapshot.length : 0,
  })) };
}
