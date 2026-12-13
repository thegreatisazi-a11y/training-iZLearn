import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { AppError } from '../utils/response';
import { renderPdfFromHtml } from '../utils/pdfGenerator';
import * as storage from './storage.service';
import { generateCertificateNumber } from '../utils/certificateNumber';
import { formatDate } from '../utils/dateUtils';
import { escapeHtml } from '../utils/reportHeader';
import type { Request } from 'express';
import { hasPermission } from '../utils/permissions';
import { assertInTeamScope, teamScope } from '../utils/dataScope';
import { signFromRequest } from './eSignature.service';
import type { PermissionMatrix } from '@izlearn/shared';
import { getOrgInfo } from './systemConfig.service';
import { getDefaultTemplate } from './certificateTemplate.service';
import { recordEvent } from './auditTrail.service';
import { renderCertificateTemplateHtml, type CertificatePlaceholderData } from '@izlearn/shared';

interface CertContext {
  isInduction: boolean;
  orgName: string;
  logoPath: string;
  signatoryName: string;
  signatoryTitle: string;
  fullName: string;
  employeeId: string;
  topicTitle: string;
  topicCode: string;
  topicVersion: number | null;
  score: number | null;
  completionDate: string;
  certificateNumber: string;
}

function renderCertificateHtml(c: CertContext): string {
  const accent = c.isInduction ? '#7c3aed' : '#0f766e';
  const heading = c.isInduction ? 'Induction Training Certificate' : 'Certificate of Training Completion';
  const logo = /^(https?:|data:)/.test(c.logoPath) ? `<img src="${c.logoPath}" style="height:48px;" />` : '';
  return `<!doctype html><html><head><meta charset="utf-8"/><style>
    @page { size: A4 landscape; margin: 0; }
    body { font-family: Georgia, 'Times New Roman', serif; margin:0; }
    .frame { margin:18px; border:6px double ${accent}; padding:40px 60px; height:calc(100% - 36px); position:relative; text-align:center; }
    .wm { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%) rotate(-30deg); font-size:120px; color:${accent}; opacity:.06; font-weight:bold; }
    h1 { color:${accent}; font-size:30px; margin:18px 0 4px; }
    .name { font-size:34px; margin:18px 0; border-bottom:2px solid #999; display:inline-block; padding:0 30px 6px; }
    .meta { font-size:15px; color:#333; margin:6px 0; }
    .sig { margin-top:60px; display:flex; justify-content:space-between; font-size:13px; }
    .sig div { border-top:1px solid #333; padding-top:6px; width:240px; }
    .cn { position:absolute; bottom:18px; right:24px; font-size:11px; color:#666; }
  </style></head><body>
    <div class="frame">
      <div class="wm">${escapeHtml(c.orgName)}</div>
      ${logo}
      <div class="meta"><strong>${escapeHtml(c.orgName)}</strong></div>
      <h1>${heading}</h1>
      <div class="meta">This is to certify that</div>
      <div class="name">${escapeHtml(c.fullName)}${c.employeeId ? ` (${escapeHtml(c.employeeId)})` : ''}</div>
      <div class="meta">has successfully completed the training</div>
      <div class="meta"><strong>${escapeHtml(c.topicTitle)}</strong> &nbsp;[${escapeHtml(c.topicCode)}]${c.topicVersion !== null ? ` &nbsp;<span style="color:#666;">Version ${c.topicVersion}</span>` : ''}</div>
      ${c.score !== null ? `<div class="meta">Score achieved: <strong>${c.score}%</strong></div>` : ''}
      <div class="meta">Completion Date: ${escapeHtml(c.completionDate)}</div>
      <div class="sig">
        <div>${escapeHtml(c.signatoryName)}<br/><span style="color:#666;">${escapeHtml(c.signatoryTitle)}</span></div>
        <div>Authorised Signatory</div>
      </div>
      <div class="cn">Certificate No: ${escapeHtml(c.certificateNumber)}</div>
    </div>
  </body></html>`;
}

/** Generate (idempotently) the PDF certificate for a passed attempt. */
export async function issueForAttempt(attemptId: string) {
  const existing = await prisma.certificate.findFirst({ where: { attemptId, isDeleted: false } });
  if (existing) return existing;

  const attempt = await prisma.assessmentAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt) throw AppError.notFound('Attempt not found');
  if (!attempt.isPassed) throw AppError.badRequest('A certificate can only be issued for a passed attempt.');

  const [user, topic, org] = await Promise.all([
    prisma.user.findUnique({ where: { id: attempt.userId } }),
    prisma.trainingTopic.findUnique({ where: { id: attempt.topicId } }),
    getOrgInfo(),
  ]);
  if (!user || !topic) throw AppError.notFound('User or course not found');

  const certificateNumber = generateCertificateNumber();
  const isInduction = topic.trainingType === 'INDUCTION';
  const key = `certificates/${certificateNumber}.pdf`;

  const completionDate = formatDate(attempt.completedAt ?? new Date(), org.timezone);
  // A reading-only course is completed by read & acknowledge — there is no assessment, so no
  // score is printed. (Checked via the question snapshot so legacy attempts that stored a
  // placeholder 100% are covered too.)
  const gradedAssessment = ((attempt.questionsUsed as unknown[] | null) ?? []).length > 0;
  const certScore = gradedAssessment ? attempt.score ?? null : null;

  // Use the admin-configured default template for this certificate type when one
  // exists; otherwise fall back to the built-in default layout (UR-36 / Module 8).
  const template = await getDefaultTemplate(isInduction ? 'INDUCTION' : 'TRAINING');
  let html: string;
  let landscape = true;
  let pageFormat: 'A4' | 'Letter' = 'A4';

  if (template) {
    const data: CertificatePlaceholderData = {
      employeeName: user.fullName,
      employeeId: user.employeeId,
      topicName: topic.title,
      topicCode: topic.topicCode,
      topicVersion: String(attempt.topicVersion ?? topic.currentVersion),
      completionDate,
      score: certScore !== null ? String(certScore) : '',
      certificateNumber,
      orgName: org.name,
    };
    html = renderCertificateTemplateHtml(template, data);
    landscape = template.orientation === 'LANDSCAPE';
    pageFormat = template.pageSize === 'LETTER' ? 'Letter' : 'A4';
  } else {
    html = renderCertificateHtml({
      isInduction,
      orgName: org.name,
      logoPath: org.logoPath,
      signatoryName: org.signatoryName,
      signatoryTitle: org.signatoryTitle,
      fullName: user.fullName,
      employeeId: user.employeeId,
      topicTitle: topic.title,
      topicCode: topic.topicCode,
      topicVersion: attempt.topicVersion ?? topic.currentVersion,
      score: certScore,
      completionDate,
      certificateNumber,
    });
  }

  // Certificates are full-bleed (own border/frame + @page margin:0). Render with zero
  // page margin and the CSS page size so nothing is pushed onto a blank second page.
  const pdf = await renderPdfFromHtml(html, {
    landscape,
    format: pageFormat,
    margin: { top: '0', bottom: '0', left: '0', right: '0' },
    preferCSSPageSize: true,
  });
  await storage.putBuffer(key, pdf, 'application/pdf');

  const cert = await prisma.certificate.create({
    data: {
      userId: user.id,
      topicId: topic.id,
      topicVersion: attempt.topicVersion ?? topic.currentVersion,
      attemptId,
      certificateNumber,
      filePath: key,
      certificateType: isInduction ? 'INDUCTION' : 'TRAINING',
      createdBy: user.id,
    },
  });
  await recordEvent({ action: 'CERTIFICATE_GENERATED', entityType: 'Certificate', entityId: cert.id, newValue: { certificateNumber } });
  return cert;
}

/**
 * Manual issue (`POST /certificates/issue`, certificates:create). `issueForAttempt` itself
 * is the system's automatic issue on a pass and checks nothing about the caller; this is
 * the only path a person can trigger, so it adds what that path was missing:
 *  - the attempt's owner must be within the issuer's Certificates scope (View Team /
 *    View All Certificates) — the toggle alone used to reach anyone's attempt;
 *  - you cannot issue your own certificate (a pass issues it automatically; if that
 *    failed, someone else re-issues it);
 *  - a reason and an e-signature, as for every other controlled act.
 */
export async function issueForAttemptManually(attemptId: string, req: Request) {
  const requester = req.user!;
  const attempt = await prisma.assessmentAttempt.findUnique({ where: { id: attemptId }, select: { id: true, userId: true, isPassed: true } });
  if (!attempt) throw AppError.notFound('Attempt not found');
  if (attempt.userId === requester.id) {
    throw AppError.forbidden('You cannot issue a certificate for your own attempt. It is issued automatically when you pass.');
  }
  await assertInTeamScope(requester, 'certificates', attempt.userId, 'view_others', 'This employee is outside your Certificates scope.');
  if (!attempt.isPassed) throw AppError.badRequest('A certificate can only be issued for a passed attempt.');

  const existing = await prisma.certificate.findFirst({ where: { attemptId, isDeleted: false } });
  if (existing) return existing;

  const signatureId = await signFromRequest(req, 'AssessmentAttempt', attemptId, 'Approved');
  const cert = await issueForAttempt(attemptId);
  await recordEvent({
    action: 'CERTIFICATE_ISSUED_MANUALLY',
    entityType: 'Certificate',
    entityId: cert.id,
    newValue: { certificateNumber: cert.certificateNumber, attemptId, userId: attempt.userId, signatureId },
    reasonForChange: (req.body?.reasonForChange as string | undefined) ?? null,
  });
  return cert;
}

export async function listCertificates(filters: { userId?: string }) {
  const rows = await prisma.certificate.findMany({
    where: { isDeleted: false, ...(filters.userId ? { userId: filters.userId } : {}) },
    orderBy: { issuedAt: 'desc' },
  });
  // BUG-03/04: resolve course title + number so certificates never show a raw topicId.
  const topicIds = Array.from(new Set(rows.map((r) => r.topicId)));
  const topics = topicIds.length
    ? await prisma.trainingTopic.findMany({ where: { id: { in: topicIds } }, select: { id: true, title: true, topicNumber: true, topicCode: true } })
    : [];
  const tMap = new Map(topics.map((t) => [t.id, t]));
  return rows.map((r) => {
    const t = tMap.get(r.topicId);
    return { ...r, topicTitle: t?.title ?? null, topicNumber: t?.topicNumber ?? t?.topicCode ?? null };
  });
}

/**
 * R3: who may view WHOSE certificates (other than their own).
 *   - certificates:view_all    → everyone's;
 *   - certificates:view_others → their direct reports';
 *   - neither                  → nobody else's.
 * My Team org-wide no longer implies it (docs/PERMISSIONS_V2.md).
 *
 * Was keyed on the role NAMES 'SUPER_ADMIN' / 'supervisor' — a string match that both
 * hid the rule from Roles & Access Control and broke for any renamed or custom role.
 */
export async function certificateViewerScope(
  // permissions is REQUIRED: an optional one silently defaulted to undefined at a call
  // site and scoped EVERY viewer to their direct reports, admins included.
  requester: { id: string; roleNames: string[]; permissions: PermissionMatrix },
): Promise<{ canSeeAll: boolean; teamUserIds: string[] }> {
  const scope = await teamScope(requester, 'certificates', 'view_others');
  return scope.all ? { canSeeAll: true, teamUserIds: [] } : { canSeeAll: false, teamUserIds: scope.userIds };
}

/**
 * May the requester see this certificate? Their own always; someone else's only within
 * their Certificates scope. `forDownload` additionally needs Print Certificates.
 */
export async function assertCanAccessCertificate(
  requester: { id: string; roleNames: string[]; permissions: PermissionMatrix },
  cert: { userId: string },
  forDownload = false,
): Promise<void> {
  if (cert.userId === requester.id) return;
  const scope = await certificateViewerScope(requester);
  if (!scope.canSeeAll && !scope.teamUserIds.includes(cert.userId)) {
    throw AppError.forbidden('This certificate is outside your Certificates scope.');
  }
  if (forDownload && !hasPermission(requester.permissions, 'certificates', 'print')) {
    throw AppError.forbidden('Print Certificates permission is required to download another employee’s certificate.');
  }
}

/** R3: certificates of OTHER users the requester may view (team for a supervisor, all
 *  for admin / training coordinator). Own certificates live under "My Certificates". */
export async function listOtherCertificates(requester: { id: string; roleNames: string[]; permissions: PermissionMatrix }) {
  const scope = await certificateViewerScope(requester);
  const where: Prisma.CertificateWhereInput = { isDeleted: false, userId: { not: requester.id } };
  if (!scope.canSeeAll) where.userId = { in: scope.teamUserIds.length ? scope.teamUserIds.filter((u) => u !== requester.id) : ['__no_match__'] };
  const rows = await prisma.certificate.findMany({ where, orderBy: { issuedAt: 'desc' } });
  const topicIds = Array.from(new Set(rows.map((r) => r.topicId)));
  const userIds = Array.from(new Set(rows.map((r) => r.userId)));
  const [topics, people] = await Promise.all([
    topicIds.length
      ? prisma.trainingTopic.findMany({ where: { id: { in: topicIds } }, select: { id: true, title: true, topicNumber: true, topicCode: true } })
      : Promise.resolve([]),
    userIds.length
      ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true, employeeId: true } })
      : Promise.resolve([]),
  ]);
  const tMap = new Map(topics.map((t) => [t.id, t]));
  const uMap = new Map(people.map((u) => [u.id, u]));
  return rows.map((r) => {
    const t = tMap.get(r.topicId);
    const u = uMap.get(r.userId);
    return {
      ...r,
      topicTitle: t?.title ?? null,
      topicNumber: t?.topicNumber ?? t?.topicCode ?? null,
      userFullName: u?.fullName ?? null,
      employeeId: u?.employeeId ?? null,
    };
  });
}

export async function getCertificate(id: string) {
  const cert = await prisma.certificate.findFirst({ where: { id, isDeleted: false } });
  if (!cert) throw AppError.notFound('Certificate not found');
  return cert;
}
