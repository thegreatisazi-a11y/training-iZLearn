import { prisma } from '../config/prisma';
import { AppError } from '../utils/response';
import { auditContext } from '../utils/auditContext';
import { parseExcel } from '../utils/excelExporter';
import { recordEvent } from './auditTrail.service';
import type { MarkAttendanceInput } from '@izlearn/shared';

export async function listAttendance(scheduleId: string, visibleUserIds?: string[]) {
  const rows = await prisma.attendance.findMany({
    where: { scheduleId, isDeleted: false, ...(visibleUserIds ? { userId: { in: visibleUserIds } } : {}) },
    orderBy: { markedAt: 'desc' },
  });
  // Resolve userId → name/employee code so the UI shows names, not raw ids.
  const userIds = Array.from(new Set(rows.map((r) => r.userId)));
  const users = userIds.length
    ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true, employeeId: true } })
    : [];
  const uMap = new Map(users.map((u) => [u.id, u]));
  return rows.map((r) => ({
    ...r,
    userFullName: uMap.get(r.userId)?.fullName ?? null,
    employeeId: uMap.get(r.userId)?.employeeId ?? null,
  }));
}

export interface AttendanceRights {
  create: boolean;
  edit: boolean;
}

async function upsertAttendance(
  scheduleId: string,
  userId: string,
  status: 'PRESENT' | 'ABSENT',
  markedBy: string,
  method: 'MANUAL' | 'EXCEL_UPLOAD' | 'ONLINE_AUTO',
  reasonForChange?: string,
  /** The marker's Attendance toggles; omitted for system (online auto) marking. */
  allowed?: AttendanceRights,
) {
  const existing = await prisma.attendance.findFirst({ where: { scheduleId, userId, isDeleted: false } });
  // First-time marking is "Mark Attendance" (create); changing an existing mark is
  // "Edit Attendance" (edit). Checked per row, so one toggle never implies the other.
  if (allowed) {
    if (!existing && !allowed.create) throw AppError.forbidden('Mark Attendance permission is required to record attendance.');
    if (existing && existing.status !== status && !allowed.edit) {
      throw AppError.forbidden('Edit Attendance permission is required to change attendance that is already marked.');
    }
  }
  if (existing) {
    // ATT-2: correcting an already-marked record (a status change) is a controlled GxP
    // change — require a reason and record it in the audit trail. First-time marking and
    // idempotent re-saves (same status) need none.
    if (existing.status !== status) {
      if (!reasonForChange || !reasonForChange.trim()) {
        throw AppError.badRequest('A reason for change is required to correct an already-marked attendance record.');
      }
      auditContext.setReason(reasonForChange.trim());
    }
    return prisma.attendance.update({ where: { id: existing.id }, data: { status, markedBy, method } });
  }
  return prisma.attendance.create({ data: { scheduleId, userId, status, markedBy, method, createdBy: markedBy } });
}

export async function markAttendance(input: MarkAttendanceInput, markedBy: string, allowed: AttendanceRights) {
  // L-S5: only accept attendance for users actually enrolled as trainees on this schedule.
  const enrolled = new Set(
    (await prisma.trainingAssignment.findMany({ where: { scheduleId: input.scheduleId, isDeleted: false, status: { not: 'NOT_REQUIRED' } }, select: { userId: true } })).map(
      (a) => a.userId,
    ),
  );
  const stray = input.entries.find((e) => !enrolled.has(e.userId));
  if (stray) throw AppError.badRequest('Attendance can only be marked for trainees enrolled in this schedule.');

  const results = [];
  for (const e of input.entries) {
    results.push(await upsertAttendance(input.scheduleId, e.userId, e.status, markedBy, 'MANUAL', input.reasonForChange, allowed));
  }
  return results;
}

/** Mark attendance automatically when an e-learning trainee completes content. */
export async function markOnlineAuto(scheduleId: string, userId: string, markedBy = 'SYSTEM') {
  return upsertAttendance(scheduleId, userId, 'PRESENT', markedBy, 'ONLINE_AUTO');
}

interface ExcelPreview {
  valid: Array<{ row: number; userId: string; employeeId: string; status: 'PRESENT' | 'ABSENT' }>;
  errors: Array<{ row: number; messages: string[] }>;
}

export async function previewAttendanceExcel(buffer: Buffer): Promise<ExcelPreview> {
  const rows = await parseExcel(buffer);
  const valid: ExcelPreview['valid'] = [];
  const errors: ExcelPreview['errors'] = [];
  for (const r of rows) {
    const rowNum = Number(r.__row) || 0;
    const employeeId = String(r.EmployeeID ?? r.employeeId ?? '').trim();
    const statusRaw = String(r.Status ?? r.status ?? '').trim().toUpperCase();
    const messages: string[] = [];
    if (!employeeId) messages.push('EmployeeID is required');
    if (!['PRESENT', 'ABSENT'].includes(statusRaw)) messages.push('Status must be PRESENT or ABSENT');
    const user = employeeId ? await prisma.user.findFirst({ where: { employeeId, isDeleted: false } }) : null;
    if (employeeId && !user) messages.push(`No user found for EmployeeID ${employeeId}`);
    if (messages.length || !user) errors.push({ row: rowNum, messages });
    else valid.push({ row: rowNum, userId: user.id, employeeId, status: statusRaw as 'PRESENT' | 'ABSENT' });
  }
  return { valid, errors };
}

export async function commitAttendanceExcel(scheduleId: string, buffer: Buffer, markedBy: string, allowed: AttendanceRights) {
  const preview = await previewAttendanceExcel(buffer);
  for (const v of preview.valid) {
    await upsertAttendance(scheduleId, v.userId, v.status, markedBy, 'EXCEL_UPLOAD', undefined, allowed);
  }
  await recordEvent({
    action: 'FILE_UPLOAD',
    entityType: 'Attendance',
    entityId: scheduleId,
    newValue: { committed: preview.valid.length, failed: preview.errors.length },
  });
  return { committed: preview.valid.length, failed: preview.errors.length, errors: preview.errors };
}
