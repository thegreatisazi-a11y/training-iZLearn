import { Prisma, type AuditTrail } from '@prisma/client';
import { prisma } from '../config/prisma';
import { auditContext, SYSTEM_ACTOR } from '../utils/auditContext';
import type { AuditAction } from '@izlearn/shared';
import { matchesAuditSearch, type AuditSearchNames } from './auditSearch';

export interface RecordEventInput {
  action: AuditAction | string;
  entityType?: string;
  entityId?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reasonForChange?: string | null;
  actor?: { userId: string; userFullName: string; userUsername?: string; sessionId?: string; activeRoleId?: string; activeRoleName?: string };
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Record an explicit audit event (LOGIN, LOGOUT, ACCESS_DENIED, EXPORT, PRINT,
 * ESIGN, RATE_LIMITED, …) that is not a plain data mutation. Data mutations are
 * captured automatically by the Prisma audit middleware.
 *
 * Writes directly to the (insert-only) AuditTrail table.
 */
export async function recordEvent(input: RecordEventInput): Promise<void> {
  const store = auditContext.getStore();
  const actor = input.actor ? { ...(store?.actor.userId === input.actor.userId ? store.actor : {}), ...input.actor } : store?.actor ?? SYSTEM_ACTOR;
  await prisma.auditTrail.create({
    data: {
      userId: actor.userId,
      userFullName: actor.userFullName,
      userUsername: actor.userUsername ?? null,
      activeRoleId: actor.activeRoleId ?? null,
      activeRoleName: actor.activeRoleName ?? null,
      action: input.action,
      entityType: input.entityType ?? 'System',
      entityId: input.entityId ?? null,
      oldValue: (input.oldValue ?? undefined) as Prisma.InputJsonValue | undefined,
      newValue: (input.newValue ?? undefined) as Prisma.InputJsonValue | undefined,
      reasonForChange: input.reasonForChange ?? null,
      ipAddress: input.ipAddress ?? store?.ipAddress ?? null,
      userAgent: input.userAgent ?? store?.userAgent ?? null,
      sessionId: actor.sessionId ?? null,
    },
  });
}

export interface AuditQueryFilters {
  from?: Date;
  to?: Date;
  userId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export async function queryAuditTrail(filters: AuditQueryFilters) {
  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? 50;
  if (filters.search?.trim()) {
    const rows: Array<AuditTrail & { entityLabel: string | null }> = [];
    let total = 0;
    for await (const row of iterateAuditTrail(filters)) {
      if (total >= (page - 1) * pageSize && rows.length < pageSize) rows.push(row);
      total++;
    }
    return { data: rows, total, page, pageSize };
  }
  const where = auditWhere(filters);
  const [data, total] = await Promise.all([
    prisma.auditTrail.findMany({ where, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.auditTrail.count({ where }),
  ]);
  return { data: await enrichEntityLabels(data), total, page, pageSize };
}

function auditWhere(filters: AuditQueryFilters): Prisma.AuditTrailWhereInput {
  const where: Prisma.AuditTrailWhereInput = {};
  if (filters.userId) where.userId = filters.userId;
  if (filters.action) where.action = filters.action;
  if (filters.entityType) where.entityType = filters.entityType;
  if (filters.entityId) where.entityId = filters.entityId;
  if (filters.from || filters.to) {
    where.timestamp = {};
    if (filters.from) (where.timestamp as Prisma.DateTimeFilter).gte = filters.from;
    if (filters.to) (where.timestamp as Prisma.DateTimeFilter).lte = filters.to;
  }

  return where;
}

/** Stream matching rows once so a filtered export does not re-scan the entire log per page. */
export async function* iterateAuditTrail(filters: AuditQueryFilters) {
  const where = auditWhere(filters);
  const search = filters.search?.trim();
  const names: AuditSearchNames = { user: new Map(), department: new Map(), location: new Map(), role: new Map(), topic: new Map(), functionalRole: new Map() };
  if (search) {
    const [users, departments, locations, roles, topics, functionalRoles] = await Promise.all([
      prisma.user.findMany({ select: { id: true, fullName: true } }),
      prisma.department.findMany({ select: { id: true, name: true } }),
      prisma.location.findMany({ select: { id: true, name: true } }),
      prisma.role.findMany({ select: { id: true, roleName: true } }),
      prisma.trainingTopic.findMany({ select: { id: true, topicNumber: true, topicCode: true, title: true } }),
      prisma.designationMaster.findMany({ select: { id: true, displayName: true } }),
    ]);
    for (const u of users) names.user.set(u.id, u.fullName);
    for (const d of departments) names.department.set(d.id, d.name);
    for (const l of locations) names.location.set(l.id, l.name);
    for (const r of roles) names.role!.set(r.id, r.roleName);
    for (const t of topics) names.topic!.set(t.id, [t.topicNumber || t.topicCode, t.title].filter(Boolean).join(' – '));
    for (const r of functionalRoles) names.functionalRole!.set(r.id, r.displayName);
  }
  let cursor: string | undefined;
  const batchSize = 200;
  for (;;) {
    const batch = await prisma.auditTrail.findMany({
      where,
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!batch.length) return;
    const enriched = await enrichEntityLabels(batch);
    for (const row of enriched) if (!search || matchesAuditSearch(row, search, names)) yield row;
    if (batch.length < batchSize) return;
    cursor = batch[batch.length - 1].id;
  }
}

/**
 * CR-AU1: the "Record" column must show a human-readable name, never a raw id. Resolve
 * each audited record's id → a label appropriate to its entity type, in batched queries.
 * If a record was deleted, recover its label from the immutable audit snapshot
 * where possible. The presentation layer never falls back to a raw id.
 */
async function enrichEntityLabels<T extends { entityType: string; entityId: string | null; oldValue?: unknown; newValue?: unknown }>(rows: T[]): Promise<(T & { entityLabel: string | null })[]> {
  const idsByType = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.entityId) continue;
    if (!idsByType.has(r.entityType)) idsByType.set(r.entityType, new Set());
    idsByType.get(r.entityType)!.add(r.entityId);
  }
  const label = new Map<string, string>(); // `${type}:${id}` → label
  const put = (type: string, id: string, v: string) => label.set(`${type}:${id}`, v);
  const idsOf = (type: string) => Array.from(idsByType.get(type) ?? []);
  const truncate = (s: string, n = 60) => (s && s.length > n ? `${s.slice(0, n)}…` : s);

  // Resolve user + course ids first — several relational records label via these.
  const allUserIds = new Set<string>(idsOf('User'));
  const allTopicIds = new Set<string>(idsOf('TrainingTopic'));

  // UserSession events (SESSION_TERMINATED / LOGOUT / SESSION_LOCKED) should show the
  // affected user's name, not a raw id (item 1). The stored id is inconsistent — some
  // events carry the userId, others the sessionId — so resolve both: map any sessionIds
  // to their userId, and treat the rest as userIds directly.
  const sessionIds = idsOf('UserSession');
  const sessionToUser = new Map<string, string>();
  if (sessionIds.length) {
    try {
      const sessions = await prisma.userSession.findMany({ where: { sessionId: { in: sessionIds } }, select: { sessionId: true, userId: true } });
      for (const s of sessions) {
        sessionToUser.set(s.sessionId, s.userId);
        allUserIds.add(s.userId);
      }
    } catch {
      /* skip */
    }
    for (const id of sessionIds) allUserIds.add(id); // ids that are themselves userIds
  }
  // Relational records whose label is composed from their user/course.
  const relational = ['TrainingAssignment', 'AssessmentAttempt', 'RetakeRequest', 'CurriculumVitae'] as const;
  const relRecords: Record<string, { userId?: string; topicId?: string }> = {};
  await Promise.all(
    relational.map(async (type) => {
      const ids = idsOf(type);
      if (!ids.length) return;
      try {
        const model = (prisma as unknown as Record<string, { findMany: (a: unknown) => Promise<Array<{ id: string; userId?: string; topicId?: string }>> }>)[
          type.charAt(0).toLowerCase() + type.slice(1)
        ];
        const recs = await model.findMany({ where: { id: { in: ids } }, select: { id: true, userId: true, ...(type !== 'CurriculumVitae' ? { topicId: true } : {}) } });
        for (const rec of recs) {
          relRecords[`${type}:${rec.id}`] = { userId: rec.userId, topicId: rec.topicId };
          if (rec.userId) allUserIds.add(rec.userId);
          if (rec.topicId) allTopicIds.add(rec.topicId);
        }
      } catch {
        /* unknown shape — skip */
      }
    }),
  );

  const [users, topics] = await Promise.all([
    allUserIds.size ? prisma.user.findMany({ where: { id: { in: [...allUserIds] } }, select: { id: true, fullName: true, employeeId: true } }) : [],
    allTopicIds.size ? prisma.trainingTopic.findMany({ where: { id: { in: [...allTopicIds] } }, select: { id: true, title: true, topicNumber: true, topicCode: true } }) : [],
  ]);
  const userLabel = new Map(users.map((u) => [u.id, u.employeeId ? `${u.fullName} (${u.employeeId})` : u.fullName]));
  const topicLabel = new Map(topics.map((t) => [t.id, `${t.topicNumber ?? t.topicCode} – ${t.title}`]));

  // Simple, single-field label types.
  const simple: Array<[string, () => Promise<Array<{ id: string; label: string }>>]> = [
    ['User', async () => users.filter((u) => idsByType.get('User')?.has(u.id)).map((u) => ({ id: u.id, label: userLabel.get(u.id)! }))],
    ['UserCreationRequest', async () => (await prisma.userCreationRequest.findMany({ where: { id: { in: idsOf('UserCreationRequest') } }, select: { id: true, fullName: true, employeeId: true } })).map((r) => ({ id: r.id, label: r.employeeId ? `${r.fullName} (${r.employeeId})` : r.fullName }))],
    ['TrainingTopic', async () => topics.filter((t) => idsByType.get('TrainingTopic')?.has(t.id)).map((t) => ({ id: t.id, label: topicLabel.get(t.id)! }))],
    ['Role', async () => (await prisma.role.findMany({ where: { id: { in: idsOf('Role') } }, select: { id: true, roleName: true } })).map((r) => ({ id: r.id, label: r.roleName }))],
    ['Department', async () => (await prisma.department.findMany({ where: { id: { in: idsOf('Department') } }, select: { id: true, name: true } })).map((r) => ({ id: r.id, label: r.name }))],
    ['Location', async () => (await prisma.location.findMany({ where: { id: { in: idsOf('Location') } }, select: { id: true, name: true } })).map((r) => ({ id: r.id, label: r.name }))],
    ['DesignationMaster', async () => (await prisma.designationMaster.findMany({ where: { id: { in: idsOf('DesignationMaster') } }, select: { id: true, displayName: true } })).map((r) => ({ id: r.id, label: r.displayName }))],
    ['TrainingMaterial', async () => (await prisma.trainingMaterial.findMany({ where: { id: { in: idsOf('TrainingMaterial') } }, select: { id: true, originalFileName: true } })).map((r) => ({ id: r.id, label: r.originalFileName }))],
    ['Question', async () => (await prisma.question.findMany({ where: { id: { in: idsOf('Question') } }, select: { id: true, questionText: true } })).map((r) => ({ id: r.id, label: truncate(r.questionText) }))],
    ['Certificate', async () => (await prisma.certificate.findMany({ where: { id: { in: idsOf('Certificate') } }, select: { id: true, certificateNumber: true } })).map((r) => ({ id: r.id, label: r.certificateNumber }))],
    ['JobDescription', async () => (await prisma.jobDescription.findMany({ where: { id: { in: idsOf('JobDescription') } }, select: { id: true, title: true } })).map((r) => ({ id: r.id, label: r.title }))],
    ['JDTemplate', async () => (await prisma.jDTemplate.findMany({ where: { id: { in: idsOf('JDTemplate') } }, select: { id: true, title: true } })).map((r) => ({ id: r.id, label: r.title }))],
    ['TopicBundle', async () => (await prisma.topicBundle.findMany({ where: { id: { in: idsOf('TopicBundle') } }, select: { id: true, name: true } })).map((r) => ({ id: r.id, label: r.name }))],
  ];
  await Promise.all(
    simple.map(async ([type, fetch]) => {
      if (!idsByType.has(type)) return;
      try {
        for (const { id, label: l } of await fetch()) put(type, id, l);
      } catch {
        /* skip */
      }
    }),
  );

  // UserSession → the affected user's name (item 1).
  for (const id of sessionIds) {
    const uid = sessionToUser.get(id) ?? id;
    const name = userLabel.get(uid);
    if (name) put('UserSession', id, name);
  }

  // Relational composite labels: "<user> · <course>".
  for (const type of relational) {
    for (const id of idsOf(type)) {
      const rec = relRecords[`${type}:${id}`];
      if (!rec) continue;
      const parts = [rec.userId ? userLabel.get(rec.userId) : null, rec.topicId ? topicLabel.get(rec.topicId) : null].filter(Boolean);
      if (parts.length) put(type, id, parts.join(' · '));
    }
  }

  const snapshotLabel = (r: T): string | null => {
    const value = r.newValue && typeof r.newValue === 'object' && !Array.isArray(r.newValue) ? r.newValue : r.oldValue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const data = value as Record<string, unknown>;
    const text = (key: string) => typeof data[key] === 'string' && data[key] ? String(data[key]) : null;
    if (r.entityType === 'User' && text('fullName')) return [text('fullName'), text('employeeId') ? `(${text('employeeId')})` : null].filter(Boolean).join(' ');
    if (r.entityType === 'TrainingTopic' && text('title')) return [text('topicNumber') || text('topicCode'), text('title')].filter(Boolean).join(' – ');
    return text('roleName') || text('originalFileName') || text('certificateNumber') || text('displayName') ||
      text('fullName') || text('title') || text('name') || text('questionText') || null;
  };
  return rows.map((r) => ({ ...r, entityLabel: r.entityId ? label.get(`${r.entityType}:${r.entityId}`) ?? snapshotLabel(r) : null }));
}
