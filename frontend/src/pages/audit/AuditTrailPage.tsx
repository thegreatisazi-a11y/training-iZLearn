import { Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExportMenu } from '@/components/common/ExportMenu';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/common/DataTable';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { useAuthStore } from '@/store/authStore';
import { svc, downloadBlob, filenameFromResponse } from '@/services';
import { printPdfBlob } from '@/lib/print';
import { apiError } from '@/lib/axios';
import { toast } from '@/store/uiStore';
import { formatDateTime, formatDateTimeSeconds } from '@/lib/format';
import { AUDIT_ENTITY_LABELS, auditEntityLabel, formatAuditChangeDetails, formatAuditRecordLabel } from '@izlearn/shared';

interface AuditEntry {
  id: string;
  timestamp: string;
  userFullName: string;
  userUsername?: string | null;
  activeRoleName?: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel?: string | null;
  reasonForChange: string | null;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
}

/**
 * Display labels for the stored `entityType` values.
 *
 * The stored strings are the internal model names and are deliberately never renamed — audit rows
 * are immutable, and a course's history would split across two labels (see CLAUDE.md). So the
 * VALUE stays `TrainingTopic` while what the user reads says "Course", the same override pattern
 * used by REPORT_LABELS on the Reports page. Anything not listed falls back to the raw value with
 * its camel case spaced out, so a newly-audited entity is still readable before it is added here.
 */
/** Filter options, ordered by label so the list is scannable. */
const ENTITY_TYPE_OPTIONS = Object.keys(AUDIT_ENTITY_LABELS)
  .map((value) => ({ value, label: AUDIT_ENTITY_LABELS[value] }))
  .sort((a, b) => a.label.localeCompare(b.label));

// Fields whose values are user IDs — resolved to the user's name in change details.
const USER_ID_FIELDS = new Set([
  'approvedBy', 'createdBy', 'updatedBy', 'assignedBy', 'decidedBy', 'changedBy', 'identifiedBy',
  'supervisorId', 'releasedBy', 'userId', 'createdUserId', 'evaluatorId', 'trainerId', 'markedBy', 'archivedBy', 'notRequiredBy',
]);
// Fields whose values are department / location IDs — resolved to their name in change details.
const DEPT_ID_FIELDS = new Set(['departmentId']);
const LOC_ID_FIELDS = new Set(['locationId']);
type ResolveName = (id: string) => string | undefined;
interface NameResolvers {
  user: ResolveName;
  dept: ResolveName;
  loc: ResolveName;
  role?: ResolveName;
  topic?: ResolveName;
  functionalRole?: ResolveName;
}

/**
 * Human-readable change details for an audit row:
 *  - before→after field diff when both snapshots exist,
 *  - otherwise the event payload (newValue) — so ESIGN / FILE_DOWNLOAD / EXPORT etc. show context,
 *  - otherwise a friendly action description so no row is left blank.
 * User-id fields are resolved to names.
 */
export function changeSummary(entry: AuditEntry, resolvers?: NameResolvers): string {
  return formatAuditChangeDetails(entry, {
    resolveId: (key, id) => {
      if (USER_ID_FIELDS.has(key) || ['actorId', 'triggeredBy', 'byUserId'].includes(key)) return resolvers?.user(id);
      if (DEPT_ID_FIELDS.has(key)) return resolvers?.dept(id);
      if (LOC_ID_FIELDS.has(key)) return resolvers?.loc(id);
      if (key === 'roleId' || key === 'roleIds') return resolvers?.role?.(id);
      if (key === 'topicId' || key === 'topicIds') return resolvers?.topic?.(id);
      if (key === 'designationId' || key === 'designationIds' || key === 'functionalRoleId') return resolvers?.functionalRole?.(id);
      return undefined;
    },
    formatDate: formatDateTime,
  });
}

/**
 * An action code that may wrap only between its words: FILE_DOWNLOAD breaks as
 * FILE_/DOWNLOAD, never as FILE_DOWNLOA/D. The code itself is shown unchanged — it is the
 * stored value an auditor searches and exports by, so it is not reworded.
 */
function ActionCode({ code }: { code: string }) {
  const parts = code.split('_');
  return (
    <Badge className="max-w-full whitespace-normal break-normal rounded-md leading-4" tone={code}>
      <span>{parts.map((p, i) => (i < parts.length - 1 ? <Fragment key={i}>{p}_<wbr /></Fragment> : <Fragment key={i}>{p}</Fragment>))}</span>
    </Badge>
  );
}

/** "Label: value" lines from formatAuditChangeDetails, shown as a compact label/value list. */
function ChangeDetails({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split('\n').filter((l) => l.trim());
  if (!lines.length) return <span className="text-slate-400">—</span>;
  // A long entry (a whole permission matrix, say) is collapsed so one row cannot fill the
  // page; the full text is one click away and always complete in the export.
  const long = text.length > 320 || lines.length > 6;
  return (
    <div>
    <dl className={`space-y-1 text-xs leading-5${long && !expanded ? ' line-clamp-6' : ''}`}>
      {lines.map((line, i) => {
        const at = line.indexOf(': ');
        // Only a short leading label counts as one; anything else is a free-text line.
        if (at > 0 && at <= 40) {
          return (
            <div key={i} className="break-words">
              <dt className="inline font-medium text-slate-500">{line.slice(0, at)}: </dt>
              <dd className="inline text-slate-700">{line.slice(at + 2)}</dd>
            </div>
          );
        }
        return <div key={i} className="break-words text-slate-700">{line}</div>;
      })}
    </dl>
    {long && (
      <button type="button" className="mt-1 text-xs font-medium text-primary hover:underline" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        {expanded ? 'Show less' : 'Show all'}
      </button>
    )}
    </div>
  );
}

const ACTIONS = [
  'CREATE', 'UPDATE', 'SOFT_DELETE', 'APPROVE', 'REJECT', 'LOGIN', 'LOGOUT', 'LOGIN_FAILED',
  'SESSION_TERMINATED', 'SESSION_LOCKED', 'SESSION_UNLOCKED', 'ROLE_SWITCH', 'EXPORT', 'PRINT', 'ESIGN', 'CONFIG_CHANGE',
  'PERMISSION_CHANGE', 'FILE_UPLOAD', 'FILE_DOWNLOAD', 'BACKUP_TRIGGERED', 'AUTO_DEACTIVATED_AD_SYNC',
  'ASSESSMENT_SUBMITTED', 'CERTIFICATE_GENERATED', 'ACCESS_DENIED', 'RATE_LIMITED',
].map((a) => ({ value: a, label: a }));

export default function AuditTrailPage() {
  const canExport = useAuthStore((s) => s.hasPermission)('auditTrail', 'export');
  const canPrint = useAuthStore((s) => s.hasPermission)('auditTrail', 'print');
  const [page, setPage] = useState(1);

  // Resolve user IDs in change details to names (e.g. "Approved By: … → System Administrator").
  // Every name an audit row can mention comes from Audit Trail's own lookup (guarded by
  // View Audit Trail), retired and deleted records included — an auditor needs no access
  // to Users, Courses, Roles or Master Setup to read the trail.
  const namesQ = useQuery({ queryKey: ['audit', 'names'], queryFn: () => svc.lookups.auditNames() });
  const names = namesQ.data;
  const byId = (xs: Array<{ id: string; name: string }> | undefined) => new Map((xs ?? []).map((x) => [x.id, x.name]));
  const userNameById = useMemo(() => new Map((names?.people ?? []).map((u) => [u.id, u.fullName])), [names]);
  // Resolve department / location IDs in change details to their names (CR: item 5).
  const deptNameById = useMemo(() => byId(names?.departments), [names]);
  const locNameById = useMemo(() => byId(names?.locations), [names]);
  // Options for the User filter dropdown (searchable), mirroring the Reports page.
  const userOpts = useMemo(
    () =>
      (names?.people ?? []).map((u) => ({
        value: u.id,
        label: u.windowsUsername,
      })),
    [names],
  );

  // CR-AU1: resolve the audited record's id → a readable name per entity type.
  const topicNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of names?.courses ?? []) {
      const name = [t.code, t.title].filter(Boolean).join(' – ');
      if (name) map.set(t.id, name);
    }
    return map;
  }, [names]);
  const roleNameById = useMemo(() => byId(names?.roles), [names]);
  const functionalRoleNameById = useMemo(() => byId(names?.designations), [names]);
  const resolvers: NameResolvers = useMemo(
    () => ({
      user: (id) => userNameById.get(id), dept: (id) => deptNameById.get(id), loc: (id) => locNameById.get(id),
      role: (id) => roleNameById.get(id), topic: (id) => topicNameById.get(id),
      functionalRole: (id) => functionalRoleNameById.get(id),
    }),
    [userNameById, deptNameById, locNameById, roleNameById, topicNameById, functionalRoleNameById],
  );
  const recordName = useMemo(() => {
    return (entityType: string, entityId: string | null): string | null => {
      if (!entityId) return null;
      switch (entityType) {
        case 'User':
        case 'UserCreationRequest':
          return userNameById.get(entityId) ?? null;
        case 'TrainingTopic':
          return topicNameById.get(entityId) ?? null;
        case 'Role':
          return roleNameById.get(entityId) ?? null;
        case 'DesignationMaster':
          return functionalRoleNameById.get(entityId) ?? null;
        default:
          return null;
      }
    };
  }, [topicNameById, roleNameById, functionalRoleNameById, userNameById]);
  // Item 7: live export progress percentage.
  const [exportPct, setExportPct] = useState<number | null>(null);

  // Applied filters (drive the query); the form mutates draft state then commits via Search.
  const [filters, setFilters] = useState({ from: '', to: '', userId: '', action: '', entityType: '', search: '' });
  const [draft, setDraft] = useState(filters);

  const { data, isLoading } = useQuery({
    queryKey: ['audit', page, filters],
    queryFn: () =>
      svc.audit.list({
        page,
        pageSize: 50,
        from: filters.from || undefined,
        to: filters.to || undefined,
        userId: filters.userId || undefined,
        action: filters.action || undefined,
        entityType: filters.entityType || undefined,
        search: filters.search || undefined,
      }),
  });

  const exportMutation = useMutation({
    // Item 6: audit-trail export no longer requires an e-signature.
    mutationFn: async ({ fmt, print }: { fmt: 'xlsx' | 'csv' | 'pdf'; print?: boolean }) => {
      setExportPct(0);
      const res = await svc.audit.export(
        fmt,
        {
          from: filters.from || undefined,
          to: filters.to || undefined,
          userId: filters.userId || undefined,
          action: filters.action || undefined,
          entityType: filters.entityType || undefined,
          search: filters.search || undefined,
        },
        setExportPct,
      );
      return { blob: res.data as Blob, print: !!print, filename: filenameFromResponse(res, `audit-trail.${fmt}`) };
    },
    onSettled: () => setExportPct(null),
    onSuccess: ({ blob, print, filename }) => {
      // Print renders the same server PDF and opens the print dialog; everything else
      // downloads under the SERVER's standardised name (a.download overrides the header,
      // so building a name here silently discarded izlearn_audit-trail_<stamp>.<ext>).
      if (print) {
        if (!printPdfBlob(blob)) toast.error('Please allow pop-ups to print the audit trail.');
        return;
      }
      downloadBlob(blob, filename);
      toast.success('Audit trail exported.');
    },
    onError: async (e) => {
      // A blob responseType means error bodies arrive as a Blob — read the JSON message out.
      const blob = (e as { response?: { data?: unknown } })?.response?.data;
      if (blob instanceof Blob) {
        try {
          const parsed = JSON.parse(await blob.text());
          toast.error(parsed?.error?.message || 'Export failed.');
          return;
        } catch {
          /* fall through */
        }
      }
      toast.error(apiError(e));
    },
  });

  function applyFilters() {
    setPage(1);
    setFilters(draft);
  }

  const columns: Column<AuditEntry>[] = [
    {
      key: 'timestamp',
      header: 'Timestamp',
      render: (r) => {
        // Date over time, so the column stays narrow and both stay readable.
        const [date, time] = formatDateTimeSeconds(r.timestamp).split(' ');
        return (
          <div className="tabular-nums">
            <div className="text-slate-700">{date}</div>
            {time && <div className="text-xs text-slate-500">{time}</div>}
          </div>
        );
      },
    },
    {
      key: 'userUsername',
      header: 'User / Active Role',
      render: (r) => (
        <div>
          <div className="break-words font-medium text-slate-800">{r.userUsername || r.userFullName}</div>
          <div className="mt-0.5 text-xs text-slate-500">{r.activeRoleName ? `As ${r.activeRoleName}` : 'Role context unavailable'}</div>
        </div>
      ),
    },
    { key: 'action', header: 'Action', render: (r) => <ActionCode code={r.action} /> },
    // The stored value stays as-is; only what the user reads is mapped (see ENTITY_LABELS).
    { key: 'entityType', header: 'Entity', render: (r) => auditEntityLabel(r.entityType) },
    {
      key: 'record',
      header: 'Record',
      render: (r) => {
        // Prefer the backend-resolved label (covers all entity types), then the local
        // resolver, then a readable unavailable label if nothing resolved.
        const name = r.entityLabel ?? recordName(r.entityType, r.entityId);
        const full = formatAuditRecordLabel(r.entityType, r.entityId, name);
        // Allow the full record name to use multiple lines instead of hiding it.
        return (
          <span className="block whitespace-normal break-words text-slate-700" title={full}>
            {full}
          </span>
        );
      },
    },
    {
      key: 'changeDetails',
      header: 'Change Details',
      render: (r) => <ChangeDetails text={changeSummary(r, resolvers)} />,
    },
    {
      key: 'reasonForChange',
      header: 'Remark',
      render: (r) => (r.reasonForChange ? <span className="block break-words text-slate-700">{r.reasonForChange}</span> : <span className="text-slate-400">—</span>),
    },
  ];
  // Fixed widths so long records and details wrap inside their column instead of pushing
  // the others around. Rows are separated by lines only — no vertical borders.
  const widths: Record<string, string> = {
    timestamp: 'w-[8%]', userUsername: 'w-[12%]', action: 'w-[12%]', entityType: 'w-[10%]',
    record: 'w-[17%]', changeDetails: 'w-[28%]', reasonForChange: 'w-[13%]',
  };
  const auditColumns = columns.map((column) => ({
    ...column,
    className: `${widths[column.key] ?? ''} py-3 align-top whitespace-normal`,
  }));

  return (
    <div>
      <PageHeader
        title="Audit Trail"
        description="Immutable record of all system actions (21 CFR Part 11)."
        actions={
          (canExport || canPrint) && (
            <ExportMenu
              busy={exportMutation.isPending}
              formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
              onSelect={(f) =>
                f === 'print'
                  ? exportMutation.mutate({ fmt: 'pdf', print: true })
                  : exportMutation.mutate({ fmt: f === 'excel' ? 'xlsx' : (f as 'csv' | 'pdf') })
              }
            />
          )
        }
      />

      <Card className="mb-6">
        <CardContent>
          {/* Wrapped in a form so pressing Enter in any field applies the filters. */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyFilters();
            }}
          >
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="From">
                <Input type="date" value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
              </Field>
              <Field label="To">
                <Input type="date" value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
              </Field>
              <Field label="Action">
                <Select options={ACTIONS} value={draft.action} onChange={(e) => setDraft((d) => ({ ...d, action: e.target.value }))} placeholder="Any action" />
              </Field>
              <Field label="User">
                <Select options={userOpts} value={draft.userId} onChange={(e) => setDraft((d) => ({ ...d, userId: e.target.value }))} placeholder="All users" />
              </Field>
              {/* A free-text box required typing the internal model name exactly — "Course"
                  matched nothing, because the stored value is `TrainingTopic`. */}
              <Field label="Entity type">
                <Select
                  options={ENTITY_TYPE_OPTIONS}
                  value={draft.entityType}
                  onChange={(e) => setDraft((d) => ({ ...d, entityType: e.target.value }))}
                  placeholder="All entity types"
                />
              </Field>
              <Field label="Search">
                <Input
                  value={draft.search}
                  onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))}
                  placeholder="Username, role, action, entity, record, details, remark, IP…"
                />
              </Field>
            </div>
            <Button type="submit">Search</Button>
          </form>
        </CardContent>
      </Card>

      <DataTable
        columns={auditColumns}
        tableClassName="table-fixed min-w-[1100px] [&_tbody]:divide-slate-200 [&_thead_th]:border-b [&_thead_th]:border-slate-200"
        rows={(data?.data ?? []) as unknown as AuditEntry[]}
        loading={isLoading}
        page={page}
        pageSize={50}
        total={data?.total ?? 0}
        onPageChange={setPage}
        emptyText="No audit records match the filters."
      />

    </div>
  );
}
