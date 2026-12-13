import { Request, Response } from 'express';
import { asyncHandler, sendPaginated, AppError } from '../utils/response';
import { exportToExcel } from '../utils/excelExporter';
import { iterateAuditTrail, queryAuditTrail, recordEvent } from '../services/auditTrail.service';
import { escapeCsv } from '../utils/csvExporter';
import { renderPdfFromHtml } from '../utils/pdfGenerator';
import { buildHeaderTemplate, buildFooterTemplate, escapeHtml } from '../utils/reportHeader';
import { getOrgInfo } from '../services/systemConfig.service';
import { formatDateTime, formatDateTimeSeconds, toEndBound, formatStamp } from '../utils/dateUtils';
import { auditEntityLabel, exportFilename, formatAuditChangeDetails, formatAuditRecordLabel } from '@izlearn/shared';
import { prisma } from '../config/prisma';
import { logger } from '../config/logger';

function parseFilters(src: Record<string, unknown>) {
  return {
    from: src.from ? new Date(String(src.from)) : undefined,
    to: src.to ? toEndBound(String(src.to)) : undefined,
    userId: src.userId ? String(src.userId) : undefined,
    action: src.action ? String(src.action) : undefined,
    entityType: src.entityType ? String(src.entityType) : undefined,
    entityId: src.entityId ? String(src.entityId) : undefined,
    search: src.search ? String(src.search) : undefined,
    page: src.page ? parseInt(String(src.page), 10) : 1,
    pageSize: src.pageSize ? parseInt(String(src.pageSize), 10) : 50,
  };
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  const r = await queryAuditTrail(parseFilters(req.query as Record<string, unknown>));
  sendPaginated(res, r.data, { page: r.page, pageSize: r.pageSize, total: r.total });
});

// Item 6: the raw "Entity ID" column is removed from exports; the human-readable
// "Record" (entityLabel) replaces it, matching the on-screen table.
const COLUMNS = [
  { header: 'Timestamp', key: 'timestamp' },
  { header: 'Username', key: 'userUsername' },
  { header: 'Active Role', key: 'activeRoleName' },
  { header: 'Action', key: 'action' },
  { header: 'Entity Type', key: 'entityType' },
  { header: 'Record', key: 'record' },
  { header: 'Changes (old → new)', key: 'changes' },
  { header: 'Remark', key: 'reasonForChange' },
  { header: 'IP Address', key: 'ipAddress' },
];

const USER_ID_FIELDS = new Set([
  'approvedBy', 'createdBy', 'updatedBy', 'assignedBy', 'decidedBy', 'changedBy', 'identifiedBy',
  'supervisorId', 'releasedBy', 'userId', 'createdUserId', 'evaluatorId', 'trainerId', 'markedBy', 'archivedBy',
]);
/** Name lookup maps so id-valued fields render as names, not raw UUIDs (item 5). */
export interface NameMaps {
  user: Map<string, string>;
  dept: Map<string, string>;
  loc: Map<string, string>;
  role: Map<string, string>;
  topic: Map<string, string>;
  functionalRole: Map<string, string>;
  timezone?: string;
}

/** CR-9 / item 6: a human-readable change summary for the export "Changes" column,
 *  matching the on-screen table (before→after diff, event payload, or action label). */
function buildChangeSummary(row: { action: string; entityType: string; oldValue: unknown; newValue: unknown }, maps: NameMaps): string {
  return formatAuditChangeDetails(row, {
    maxChanges: 12,
    formatDate: (value) => formatDateTime(value, maps.timezone),
    resolveId: (key, id) => {
      if (USER_ID_FIELDS.has(key) || ['actorId', 'triggeredBy', 'byUserId', 'notRequiredBy'].includes(key)) return maps.user.get(id);
      if (key === 'departmentId') return maps.dept.get(id);
      if (key === 'locationId') return maps.loc.get(id);
      if (key === 'roleId' || key === 'roleIds') return maps.role.get(id);
      if (key === 'topicId' || key === 'topicIds') return maps.topic.get(id);
      if (key === 'designationId' || key === 'designationIds' || key === 'functionalRoleId') return maps.functionalRole.get(id);
      return undefined;
    },
  });
}

/** Load the id→name maps used to humanise change-detail values. */
async function loadNameMaps(timezone?: string): Promise<NameMaps> {
  const [users, depts, locs, roles, topics, functionalRoles] = await Promise.all([
    prisma.user.findMany({ select: { id: true, fullName: true, employeeId: true } }),
    prisma.department.findMany({ select: { id: true, name: true } }),
    prisma.location.findMany({ select: { id: true, name: true } }),
    prisma.role.findMany({ select: { id: true, roleName: true } }),
    prisma.trainingTopic.findMany({ select: { id: true, title: true, topicNumber: true, topicCode: true } }),
    prisma.designationMaster.findMany({ select: { id: true, displayName: true } }),
  ]);
  return {
    user: new Map(users.map((u) => [u.id, u.employeeId ? `${u.fullName} (${u.employeeId})` : u.fullName])),
    dept: new Map(depts.map((d) => [d.id, d.name])),
    loc: new Map(locs.map((l) => [l.id, l.name])),
    role: new Map(roles.map((r) => [r.id, r.roleName])),
    topic: new Map(topics.map((t) => [t.id, [t.topicNumber || t.topicCode, t.title].filter(Boolean).join(' – ')])),
    functionalRole: new Map(functionalRoles.map((r) => [r.id, r.displayName])),
    timezone,
  };
}

/** Export the audit trail (PDF/CSV/XLS). No e-signature required (item 6); the export
 *  itself is still recorded in the audit trail below. */
type AuditRow = Awaited<ReturnType<typeof queryAuditTrail>>['data'][number];

export const exportAudit = asyncHandler(async (req: Request, res: Response) => {
  const format = String(req.body.format || req.query.format || 'csv').toLowerCase();
  const filters = parseFilters({ ...(req.query as Record<string, unknown>), ...(req.body || {}) });
  const org = await getOrgInfo();
  const maps = await loadNameMaps(org.timezone);
  const generatedBy = req.user?.fullName;
  // IST (the configured display tz) — toLocaleString() would follow the SERVER clock, UTC on Render.
  const stamp = formatStamp(new Date(), org.timezone);
  const footer = generatedBy ? `Generated by ${generatedBy} on ${stamp}` : `Generated on ${stamp}`;

  const mapRow = (d: AuditRow): Record<string, unknown> => ({
    timestamp: formatDateTimeSeconds(d.timestamp, org.timezone),
    userUsername: d.userUsername || d.userFullName,
    activeRoleName: d.activeRoleName || 'Role context unavailable',
    action: d.action,
    entityType: auditEntityLabel(d.entityType),
    record: formatAuditRecordLabel(d.entityType, d.entityId, d.entityLabel),
    changes: buildChangeSummary(d, maps),
    reasonForChange: d.reasonForChange ?? '',
    ipAddress: d.ipAddress ?? '',
  });

  // AUD-1: stream ALL matching rows in batches — no silent row cap, and bounded memory
  // (the whole table is never materialised at once). Backs the CSV and Excel exports.
  const BATCH = 2000;
  async function* streamRows(): AsyncGenerator<Record<string, unknown>> {
    if (filters.search?.trim()) {
      for await (const row of iterateAuditTrail(filters)) yield mapRow(row);
      return;
    }
    for (let page = 1; ; page++) {
      const r = await queryAuditTrail({ ...filters, page, pageSize: BATCH });
      for (const d of r.data) yield mapRow(d);
      if (r.data.length < BATCH) return;
    }
  }

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFilename('audit-trail', 'csv')}"`);
    res.write('﻿'); // UTF-8 BOM so Excel reads accents correctly
    res.write(COLUMNS.map((c) => escapeCsv(c.header)).join(',') + '\r\n');
    let count = 0;
    for await (const row of streamRows()) {
      res.write(COLUMNS.map((c) => escapeCsv(row[c.key])).join(',') + '\r\n');
      count++;
    }
    res.write('\r\n' + escapeCsv(footer) + '\r\n');
    res.end();
    await recordEvent({ action: 'EXPORT', entityType: 'AuditTrail', newValue: { format, count } });
    return;
  }

  if (format === 'xls' || format === 'xlsx') {
    // Built with the same buffered helper as every other Excel export on the platform, so the
    // layout (title row, bold header, autofilter, "Generated by …" footer) matches them.
    //
    // This replaced ExcelJS's STREAMING WorkbookWriter piped straight into the response, which
    // produced a file Excel rejected with "the file format or file extension is not valid" — the
    // audit trail was the only export using that path, and the only one that failed. Buffering
    // also restores a real Content-Length, so the download shows a progress percentage.
    //
    // Buffering means the sheet must be bounded. Excel itself stops at ~1,048,576 rows, so the cap
    // below is the practical limit either way — and when it bites it is stated IN the sheet rather
    // than silently truncating. CSV above remains the unbounded, streamed export for the full record.
    // Same cap (and same env override) as the Reports Excel export — see report.service.ts.
    const XLSX_CAP = parseInt(process.env.XLSX_MAX_ROWS || '100000', 10);
    const rows: Array<Record<string, unknown>> = [];
    let truncated = false;
    for await (const row of streamRows()) {
      if (rows.length >= XLSX_CAP) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
    const title = truncated
      ? `Audit Trail Report — first ${XLSX_CAP.toLocaleString()} rows (filtered set is larger; export as CSV for the complete record)`
      : 'Audit Trail Report';
    const buffer = await exportToExcel(
      COLUMNS.map((c) => ({ key: c.key, header: c.header, width: 22 })),
      rows,
      'Audit Trail',
      title,
      { generatedBy, generatedByEmployeeId: req.user!.employeeId, timezone: org.timezone, orgName: org.name },
    );
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFilename('audit-trail', 'xlsx')}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
    await recordEvent({ action: 'EXPORT', entityType: 'AuditTrail', newValue: { format, count: rows.length, truncated } });
    return;
  }

  // PDF — headless Chrome can't render a 100k-row table, so cap it and SAY SO in the
  // document (never a silent truncation). CSV/Excel above are unbounded for the full record.
  // A PDF is the human-readable format, not the archive — CSV and Excel above carry the complete
  // record. 5,000 rows was enough to OOM-kill a 512 MB instance (Node holds the rows and the HTML
  // string, then Chromium builds a DOM and a layout for the whole table on top of that), and a
  // 5,000-row PDF is not something anyone reads anyway. Raise PDF_MAX_ROWS on a larger instance.
  const PDF_CAP = parseInt(process.env.PDF_MAX_ROWS || '1000', 10);
  const r = await queryAuditTrail({ ...filters, page: 1, pageSize: PDF_CAP + 1 });
  const truncated = r.data.length > PDF_CAP;
  const rows = r.data.slice(0, PDF_CAP).map(mapRow);
  await recordEvent({ action: 'EXPORT', entityType: 'AuditTrail', newValue: { format, count: rows.length, truncated } });

  const cfg = {
    orgName: org.name,
    orgLogoPath: /^(https?:|data:)/.test(org.logoPath) ? org.logoPath : undefined,
    reportTitle: 'Audit Trail Report',
    generatedByName: req.user!.fullName,
    generatedByEmployeeId: req.user!.employeeId,
    generatedAt: new Date(),
    timezone: org.timezone,
  };
  // Item 6: render landscape with a fixed table layout + explicit column widths and
  // word-wrapping so the table never overflows the page and the (often long) Changes
  // column is fully shown instead of being cut off.
  const COL_WIDTH: Record<string, string> = {
    timestamp: '10%', userUsername: '10%', activeRoleName: '12%', action: '8%', entityType: '9%',
    record: '12%', changes: '26%', reasonForChange: '8%', ipAddress: '5%',
  };
  const body = `<html><head><style>
    body{font-family:Arial;font-size:8px;}
    table{width:100%;border-collapse:collapse;table-layout:fixed;}
    th,td{border:1px solid #ccc;padding:3px;text-align:left;vertical-align:top;word-break:break-word;overflow-wrap:anywhere;white-space:normal;}
    th{background:#f0f0f0;}
    colgroup col{}
  </style></head><body>
    ${truncated ? `<p style="color:#b00020;font-weight:bold;margin:0 0 6px">Showing the first ${PDF_CAP.toLocaleString()} rows. Export as CSV or Excel for the complete audit trail.</p>` : ''}
    <table>
    <colgroup>${COLUMNS.map((c) => `<col style="width:${COL_WIDTH[c.key] ?? 'auto'}" />`).join('')}</colgroup>
    <thead><tr>${COLUMNS.map((c) => `<th>${c.header}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((row) => `<tr>${COLUMNS.map((c) => `<td>${escapeHtml(String((row as Record<string, unknown>)[c.key] ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
  // CR-10: PDF generation depends on a headless Chrome (Puppeteer) which is not
  // available on every host (e.g. the free demo tier). Fail with a clear,
  // actionable message instead of an opaque 500 so the user can pick CSV/Excel.
  let pdf: Buffer;
  try {
    pdf = await renderPdfFromHtml(body, { headerHtml: buildHeaderTemplate(cfg), footerHtml: buildFooterTemplate(cfg), landscape: true });
  } catch (e) {
    // Log the real reason: swallowing it made a crashed browser indistinguishable from Chromium
    // not being installed, and the message below sent us looking at the wrong thing.
    logger.error(`Audit trail PDF export failed: ${(e as Error)?.message ?? e}`);
    throw new AppError(503, 'PDF_UNAVAILABLE', 'PDF export is unavailable on this server. Please export as Excel or CSV instead.');
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${exportFilename('audit-trail', 'pdf')}"`);
  return res.send(pdf);
});
