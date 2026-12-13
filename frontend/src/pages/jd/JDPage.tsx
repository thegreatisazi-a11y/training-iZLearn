import { useState } from 'react';
import { useOnEscape } from '@/hooks/useOnEscape';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, X, Eye, Printer, History } from 'lucide-react';
import DOMPurify from 'dompurify';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, Column } from '@/components/common/DataTable';
import { ESignatureModal, ESignaturePayload } from '@/components/common/ESignatureModal';
import { SearchableSelect, type SearchOption } from '@/components/common/SearchableSelect';
import { SignatureBlock, SignatureRecord } from '@/components/common/SignatureBlock';
import { RichTextEditor } from '@/components/common/RichTextEditor';
import { Tabs } from '@/components/ui/tabs';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { formatDate, formatDateTime } from '@/lib/format';
import { svc } from '@/services';
import { useServerSort } from '@/hooks/useServerSort';
import { JD_WORKFLOW_LABELS, jdWorkflowStatus, type JdWorkflowStatus } from '@izlearn/shared';

interface JD {
  id: string;
  title: string;
  version: number;
  nextVersion?: number;
  status: string;
  content: string;
  userId?: string;
  userFullName?: string | null;
  departmentId?: string | null;
  functionalRoleId?: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  acknowledgedAt?: string | null;
  acknowledgementComment?: string | null;
  acknowledgementText?: string | null;
  workflowStatus?: JdWorkflowStatus;
  /** From the server: whether this viewer may revise / withdraw THIS JD (View All JDs alone does not allow it). */
  canManage?: boolean;
  assignedByName?: string | null;
  assignedAt?: string | null;
  employeeCode?: string | null;
  departmentName?: string | null;
  functionalRoleName?: string | null;
}

interface JDTemplate {
  id: string;
  title: string;
  content?: string;
  functionalRoleId?: string | null;
  departmentId?: string | null;
  version?: number | null;
  departmentName?: string | null;
  functionalRoleName?: string | null;
  updatedAt?: string;
}

// I4: assignment is now template-driven — pick a template (by title), then edit the copy.
const emptyAssign = { userId: '', templateId: '', departmentId: '', title: '', content: '' };

export default function JDPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const has = useAuthStore((s) => s.hasPermission);
  // Employee JDs (Job Descriptions module) and templates (JD Templates module) are
  // separate permissions; the page shows the tab(s) the user holds.
  const canViewJDs = has('jobDescription', 'view');
  const canAssign = has('jobDescription', 'assign');
  const canPrint = has('jobDescription', 'print');
  const canExport = has('jobDescription', 'export');
  const canViewTemplates = has('jdTemplates', 'view');
  const canCreateTemplate = has('jdTemplates', 'create');
  const canEditTemplate = has('jdTemplates', 'edit');
  const canPrintTemplate = has('jdTemplates', 'print');
  const canExportTemplate = has('jdTemplates', 'export');
  // Revise / Withdraw only where the server says this JD is within the user's change scope.
  const canManage = (jd: JD) => canAssign && jd.canManage !== false;

  const [tab, setTab] = useState(canViewJDs ? 'jds' : 'templates');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [workflowFilter, setWorkflowFilter] = useState('current');
  const [creating, setCreating] = useState(false);
  const [assignForm, setAssignForm] = useState(emptyAssign);
  const [assignSignOpen, setAssignSignOpen] = useState(false);
  const [editing, setEditing] = useState<JD | null>(null);
  const [editForm, setEditForm] = useState({ title: '', content: '', departmentId: '', functionalRoleId: '' });
  const [editSignOpen, setEditSignOpen] = useState(false);
  const [signTarget, setSignTarget] = useState<{ jd: JD; action: 'OBSOLETE' } | null>(null);
  const [drawer, setDrawer] = useState<JD | null>(null);
  useOnEscape(!!drawer, () => setDrawer(null)); // the detail drawer isn't a shared Dialog — close on Esc
  const [viewing, setViewing] = useState<JD | null>(null);
  const [viewingTemplate, setViewingTemplate] = useState<JDTemplate | null>(null);
  const [templateHistoryId, setTemplateHistoryId] = useState<string | null>(null);

  const meId = useAuthStore((s) => s.user?.id);

  // Select option sources.
  const { data: lookups } = useQuery({ queryKey: ['jd-form-lookups'], queryFn: () => svc.jds.formLookups(), enabled: canAssign || canCreateTemplate || canEditTemplate });
  // Assign JD only to the supervisor's OWN team members — and never to themselves.
  // Loaded only when the Assign dialog is open.
  const { data: teamData } = useQuery({
    queryKey: ['users', 'team', 'jd-assign'],
    queryFn: () => svc.users.team({ pageSize: 1000 }),
    enabled: creating,
  });
  const assignUserOptions = ((teamData?.data ?? []) as { id: string; fullName: string; employeeId?: string }[])
    .filter((u) => u.id !== meId)
    .map((u) => ({ value: u.id, label: u.employeeId ? `${u.fullName} (${u.employeeId})` : u.fullName }));
  // Employee name and code come with each JD from the server (enrichJdsForDisplay), so
  // this page no longer borrows the Users list — which needed Users → View — to name them.
  const departmentOptions = (lookups?.departments ?? []).map((d) => ({ value: d.id, label: d.name }));
  // D-JD1: JD templates are keyed by Functional Role (DesignationMaster).
  const frList = lookups?.functionalRoles ?? [];
  const functionalRoleOptions = frList.map((d) => ({ value: d.id, label: d.displayName }));
  const frName = new Map(frList.map((d) => [d.id, d.displayName]));
  const deptName = new Map((lookups?.departments ?? []).map((d) => [d.id, d.name]));

  // JD-6: filter by lifecycle state on the SERVER so pagination and totals are correct.
  const tableSort = useServerSort(setPage);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['jds', { page, search, workflowFilter, sort: tableSort.sort }],
    queryFn: () => svc.jds.list({ page, search: search || undefined, status: workflowFilter, ...tableSort.sortParams }),
    enabled: canViewJDs,
  });
  const counts = (data as unknown as { counts?: Record<string, number> })?.counts;
  const workflow = (jd: JD) => jd.workflowStatus ?? jdWorkflowStatus(jd);
  const workflowBadge = (jd: JD) => <Badge tone={workflow(jd) === 'ACKNOWLEDGED' ? 'COMPLETED' : workflow(jd) === 'RETURNED' ? 'REJECTED' : 'PENDING'}>{JD_WORKFLOW_LABELS[workflow(jd)]}</Badge>;
  function openRevision(jd: JD) {
    setEditing(jd);
    setEditForm({ title: jd.title, content: jd.content, departmentId: jd.departmentId ?? '', functionalRoleId: jd.functionalRoleId ?? '' });
  }

  const { data: templates, isLoading: tplLoading } = useQuery({
    queryKey: ['jd-templates'],
    queryFn: () => svc.jds.listTemplates({ pageSize: 200 }),
    enabled: canViewTemplates && (tab === 'templates' || creating),
  });
  const templateList = (templates?.data ?? []) as unknown as JDTemplate[];
  const { data: assignmentCheck, isFetching: checkingAssignment, isError: assignmentCheckError, refetch: recheckAssignment } = useQuery({
    queryKey: ['jd-assignment-check', assignForm.userId, assignForm.templateId],
    queryFn: () => svc.jds.assignmentCheck(assignForm.userId, assignForm.templateId) as Promise<{ existing: JD | null }>,
    enabled: creating && !!assignForm.userId && !!assignForm.templateId && canAssign,
    staleTime: 0,
  });
  const existingAssignment = assignmentCheck?.existing;
  const { data: templateHistory, isLoading: historyLoading, isError: historyError, refetch: reloadHistory } = useQuery({
    queryKey: ['jd-template-history', templateHistoryId],
    queryFn: () => svc.jds.templateHistory(templateHistoryId!) as Promise<JDTemplate[]>,
    enabled: !!templateHistoryId,
  });
  const templateParams = (template: JDTemplate) => ({ id: template.id, version: String(template.version ?? 1) });
  // I4: searchable template picker — selecting a Title pre-fills (editable) Dept/Title/Content.
  const templateOptions: SearchOption[] = templateList.map((t) => ({
    value: t.id,
    label: t.title,
    sublabel: [t.functionalRoleId ? frName.get(t.functionalRoleId) : null, t.departmentId ? deptName.get(t.departmentId) : 'Any department'].filter(Boolean).join(' · ') || undefined,
  }));
  function selectAssignTemplate(templateId: string) {
    const tpl = templateList.find((t) => t.id === templateId);
    setAssignForm((f) => ({
      ...f,
      templateId,
      title: tpl?.title ?? '',
      content: tpl?.content ?? '',
      departmentId: tpl?.departmentId ?? '',
    }));
  }

  const { data: signatures } = useQuery({
    queryKey: ['signatures', 'JobDescription', drawer?.id],
    queryFn: () => svc.signatures.list('JobDescription', drawer!.id),
    enabled: !!drawer,
  });

  const assignMut = useMutation({
    mutationFn: (sig: ESignaturePayload) =>
      svc.jds.assignFromTemplate({
        userId: assignForm.userId,
        templateId: assignForm.templateId,
        title: assignForm.title,
        content: assignForm.content,
        departmentId: assignForm.departmentId || undefined,
        signature: sig,
      }),
    onSuccess: () => {
      toast.success('JD assigned');
      qc.invalidateQueries({ queryKey: ['jds'] });
      qc.invalidateQueries({ queryKey: ['jd-assignment-check'] });
      setCreating(false);
      setAssignForm(emptyAssign);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const editMut = useMutation({
    mutationFn: (signature: ESignaturePayload) => {
      const { reason, ...sig } = signature;
      const issue = editing!.status === 'OBSOLETE' ? svc.jds.reviseFromHistory : svc.jds.update;
      return issue(editing!.id, {
        title: editForm.title,
        content: editForm.content,
        departmentId: editForm.departmentId || undefined,
        functionalRoleId: editForm.functionalRoleId || undefined,
        reasonForChange: (reason ?? '').trim(),
        signature: sig,
      });
    },
    onSuccess: () => {
      toast.success('Job description updated');
      qc.invalidateQueries({ queryKey: ['jds'] });
      qc.invalidateQueries({ queryKey: ['jd-assignment-check'] });
      setEditing(null);
      setEditSignOpen(false);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const signMut = useMutation({
    mutationFn: ({ sig, reason }: { sig: ESignaturePayload; reason: string }) =>
      svc.jds.withdraw(signTarget!.jd.id, { signature: sig, reasonForChange: reason }),
    onSuccess: () => {
      toast.success('Decision recorded');
      qc.invalidateQueries({ queryKey: ['jds'] });
      qc.invalidateQueries({ queryKey: ['jd-assignment-check'] });
      setSignTarget(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const jdEmployeeName = (jd: JD) => jd.userFullName ?? '—';
  const jdEmployeeCode = (jd: JD) => jd.employeeCode || '—';
  const jdDepartment = (jd: JD) => jd.departmentName || (jd.departmentId ? deptName.get(jd.departmentId) ?? '—' : '—');
  const jdRole = (jd: JD) => jd.functionalRoleName || (jd.functionalRoleId ? frName.get(jd.functionalRoleId) ?? '—' : '—');

  // The server re-reads the JD and renders the PDF, so only the id travels.
  const printJD = (jd: JD) => void printDocument('job-description', { id: jd.id });

  // A JD is "active" once it is approved/under review and not obsoleted.
  const isJdActive = (r: JD) => r.status === 'APPROVED' || r.status === 'UNDER_REVIEW';

  const columns: Column<JD>[] = [
    {
      key: 'userFullName',
      header: 'User',
      render: (r) => (
        <span className="font-medium text-slate-800">
          {r.userFullName ?? '—'}
        </span>
      ),
    },
    {
      key: 'title',
      header: 'Functional Role / Title',
      render: (r) => (
        <button className="text-left font-medium text-primary hover:underline" onClick={() => setDrawer(r)}>
          {r.functionalRoleId ? frName.get(r.functionalRoleId) ?? r.title : r.title}
        </button>
      ),
    },
    { key: 'version', header: 'Version', sortKey: 'version', render: (r) => `v${r.version}` },
    { key: 'workflowStatus', header: 'Workflow Status', render: workflowBadge },
    { key: 'assignedByName', header: 'Assigned By', render: (r) => r.assignedByName ?? r.approvedByName ?? '—' },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) => (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setViewing(r)}>
            <Eye className="h-4 w-4" /> View
          </Button>
          {canPrint && (
            <Button size="sm" variant="outline" onClick={() => printJD(r)}>
              <Printer className="h-4 w-4" /> Print
            </Button>
          )}
          {canExport && <Button size="sm" variant="outline" onClick={() => void downloadDocumentPdf('job-description-export', { id: r.id })}>
            Export PDF
          </Button>}
          {/* I2: Edit is available on any non-obsolete JD (draft/under-review/approved/rejected) — controlled, e-signed. */}
          {canManage(r) && r.status !== 'OBSOLETE' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openRevision(r)}
            >
              {r.status === 'REJECTED' ? 'Revise and reissue' : 'Revise'}
            </Button>
          )}
          {/* I1: deactivating a JD requires an electronic signature. */}
          {canManage(r) && (isJdActive(r) || r.status === 'REJECTED') && (
            <Button size="sm" variant="danger" onClick={() => setSignTarget({ jd: r, action: 'OBSOLETE' })}>
              Withdraw
            </Button>
          )}
          {/* Restore: reactivate a deactivated (obsolete) JD — e-signed. */}
          {canManage(r) && r.status === 'OBSOLETE' && (
            <Button size="sm" variant="outline" onClick={() => openRevision(r)}>
              Create revision from this version
            </Button>
          )}
        </div>
      ),
    },
  ];

  const templateColumns: Column<JDTemplate>[] = [
    { key: 'title', header: 'Title', sortKey: 'title', render: (r) => <span className="font-medium text-slate-800">{r.title}</span> },
    { key: 'version', header: 'Version', sortKey: 'version', render: (r) => `v${r.version ?? 1}` },
    { key: 'functionalRole', header: 'Functional Role', sortKey: 'functionalRole', sortValue: (r) => r.functionalRoleName ?? (r.functionalRoleId ? frName.get(r.functionalRoleId) : undefined), render: (r) => r.functionalRoleName ?? (r.functionalRoleId ? frName.get(r.functionalRoleId) ?? '—' : '—') },
    { key: 'departmentName', header: 'Department', sortKey: 'departmentName', sortValue: (r) => r.departmentName ?? (r.departmentId ? deptName.get(r.departmentId) : 'Any'), render: (r) => r.departmentName ?? (r.departmentId ? deptName.get(r.departmentId) ?? '—' : 'Any') },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) => (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setViewingTemplate(r)}>
            <Eye className="h-4 w-4" /> View
          </Button>
          {canPrintTemplate && <Button size="sm" variant="outline" onClick={() => void printDocument('jd-template', templateParams(r))}><Printer className="h-4 w-4" /> Print</Button>}
          {canExportTemplate && <Button size="sm" variant="outline" onClick={() => void downloadDocumentPdf('jd-template-export', templateParams(r))}>Export PDF</Button>}
          <Button size="sm" variant="outline" onClick={() => setTemplateHistoryId(r.id)}><History className="h-4 w-4" /> History</Button>
          {canEditTemplate && (
            <Button size="sm" variant="outline" onClick={() => navigate(`/job-descriptions/templates/${r.id}`)}>
              Edit
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Job Descriptions"
        description="Assigned job descriptions, employee acknowledgements and revision history"
        actions={
          tab === 'jds'
            ? canAssign && (
                <Button onClick={() => setCreating(true)}>
                  <Plus className="h-4 w-4" /> Assign JD
                </Button>
              )
            : canCreateTemplate && (
                <Button onClick={() => navigate('/job-descriptions/templates/new')}>
                  <Plus className="h-4 w-4" /> New JD Template
                </Button>
              )
        }
      />

      <Tabs
        tabs={[
          ...(canViewJDs ? [{ key: 'jds', label: 'Job Descriptions' }] : []),
          ...(canViewTemplates ? [{ key: 'templates', label: 'Templates' }] : []),
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'jds' && (
        <>
          <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ['awaiting', 'Awaiting acknowledgement'], ['acknowledged', 'Acknowledged'],
              ['returned', 'Returned for correction'], ['history', 'History'],
            ].map(([value, label]) => <button key={value} type="button" aria-label={`Show ${label.toLowerCase()}`} aria-pressed={workflowFilter === value}
              onClick={() => { setWorkflowFilter(workflowFilter === value ? 'current' : value); setPage(1); }}
              className={`rounded-md border bg-white p-4 text-left ${workflowFilter === value ? 'border-primary ring-1 ring-primary' : 'border-slate-200'}`}>
              <span className="block text-2xl font-semibold">{counts?.[value] ?? 0}</span><span className="text-sm text-slate-500">{label}</span>
            </button>)}
          </div>
          <div className="my-4 flex flex-wrap items-center gap-3">
            <Input
              className="max-w-xs"
              placeholder="Search user, title or workflow status…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <span className="text-sm text-slate-500">{workflowFilter === 'current' ? 'All current JDs, including returned JDs' : 'Click the selected card again to show all current JDs'}</span>
            {workflowFilter !== 'current' && <Button variant="outline" size="sm" onClick={() => { setWorkflowFilter('current'); setPage(1); }}>Show all current JDs</Button>}
          </div>
          {isError && <div role="alert">Unable to load job descriptions. <Button variant="outline" onClick={() => void refetch()}>Retry</Button></div>}
          <DataTable<JD>
            columns={columns}
            rows={(data?.data ?? []) as unknown as JD[]}
            loading={isLoading}
            page={data?.page}
            pageSize={data?.pageSize}
            total={data?.total}
            onPageChange={setPage}
            sort={tableSort.sort}
            onSortChange={tableSort.onSortChange}
            emptyText="No job descriptions found."
          />
        </>
      )}

      {tab === 'templates' && (
        <div className="mt-4">
          <DataTable<JDTemplate> columns={templateColumns} rows={(templates?.data ?? []) as unknown as JDTemplate[]} loading={tplLoading} emptyText="No templates yet." />
        </div>
      )}

      {/* Assign JD (I4/I5): pick a template by title → edit the copy → assign directly (e-signed). */}
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        className="max-w-2xl"
        title="Assign JD"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)} disabled={assignMut.isPending}>
              Cancel
            </Button>
            {!existingAssignment && <Button
              onClick={() => setAssignSignOpen(true)}
              disabled={assignMut.isPending || checkingAssignment || assignmentCheckError || !assignmentCheck || !assignForm.userId || !assignForm.templateId || !assignForm.title || !assignForm.content || !lookups}
            >
              {assignMut.isPending ? 'Saving…' : 'Assign & Sign…'}
            </Button>}
          </>
        }
      >
        <Field label="Team member" required>
          <Select options={assignUserOptions} placeholder="Select a team member…" value={assignForm.userId} onChange={(e) => setAssignForm({ ...assignForm, userId: e.target.value })} />
          {assignUserOptions.length === 0 && (
            <p className="mt-1 text-xs text-slate-500">No team members found. You can only assign a JD to people who report to you.</p>
          )}
        </Field>
        <Field label="JD Template (by title)" required>
          <SearchableSelect
            placeholder="Search a JD template title…"
            options={templateOptions}
            value={assignForm.templateId}
            onChange={selectAssignTemplate}
            emptyText="No templates found"
          />
        </Field>
        {checkingAssignment && <p className="mb-3 text-sm">Checking existing assignment…</p>}
        {assignmentCheckError && <p role="alert">Unable to check the existing assignment. <Button variant="outline" onClick={() => void recheckAssignment()}>Retry</Button></p>}
        {existingAssignment && <div className="mb-4 rounded border border-amber-200 bg-amber-50 p-3 text-sm">
          <p>{jdEmployeeName(existingAssignment)} already has this JD: v{existingAssignment.version} — {JD_WORKFLOW_LABELS[workflow(existingAssignment)]}.</p>
          <p className="my-2">Revise the existing assignment to preserve its employee-specific content and version history.</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setViewing(existingAssignment)}>View existing JD</Button>
            <Button onClick={() => { setCreating(false); openRevision(existingAssignment); }}>Revise existing assignment</Button>
          </div>
        </div>}
        {!existingAssignment && <>
        <p className="mb-2 text-xs text-slate-500">
          Selecting a template fills in the Department, Title and Content below. You can edit them for this assignment; your edits do not change the template. The employee will be notified to acknowledge the assigned JD.
        </p>
        <Field label="Department">
          <Select options={[{ value: '', label: 'Use template / user department' }, ...departmentOptions]} value={assignForm.departmentId} onChange={(e) => setAssignForm({ ...assignForm, departmentId: e.target.value })} />
        </Field>
        <Field label="Title" required>
          <Input value={assignForm.title} onChange={(e) => setAssignForm({ ...assignForm, title: e.target.value })} />
        </Field>
        <Field label="Content" required>
          {/* BUG: a raw textarea showed the template's HTML markup. The rich editor
              renders it as formatted, human-readable content (and still emits HTML). */}
          <RichTextEditor value={assignForm.content} onChange={(html) => setAssignForm({ ...assignForm, content: html })} minHeightClass="min-h-[180px]" />
        </Field>
        </>}
      </Dialog>

      <ESignatureModal
        open={assignSignOpen}
        onClose={() => setAssignSignOpen(false)}
        title="Sign — Assign Job Description"
        defaultMeaning="Approved"
        onConfirm={async (sig) => {
          await assignMut.mutateAsync(sig);
          setAssignSignOpen(false);
        }}
      />

      {/* Edit JD — full assigned details; e-signed (approval before change). */}
      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        className="max-w-2xl"
        title={`${editing?.status === 'OBSOLETE' ? 'Create revision from historical JD' : 'Revise and reissue JD'}${editing?.userFullName ? ` — ${editing.userFullName}` : ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button disabled={!editForm.title || !editForm.content} onClick={() => setEditSignOpen(true)}>
              Issue revision &amp; Sign…
            </Button>
          </>
        }
      >
        {editing?.acknowledgementComment && <p className="mb-3 rounded border border-amber-200 p-3 text-sm">Employee return comment: {editing.acknowledgementComment}</p>}
        {editing?.status === 'OBSOLETE' && <p className="mb-3 text-sm">This historical version will stay unchanged. Its content will be issued as {editing.nextVersion ? `v${editing.nextVersion}` : 'a new version after the latest revision'}, requiring fresh acknowledgement.</p>}
        {(editing?.status === 'APPROVED' || editing?.status === 'REJECTED') && (
          <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {editing.status === 'REJECTED' ? 'This JD was returned for correction. Issuing the revised JD' : 'Issuing this revision'} will create v{editing.nextVersion ?? (editing.version ?? 1) + 1} and request fresh acknowledgement. v{editing.version ?? 1} will remain in Version History.
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Department">
            <Select options={[{ value: '', label: 'Any department' }, ...departmentOptions]} value={editForm.departmentId} onChange={(e) => setEditForm({ ...editForm, departmentId: e.target.value })} />
          </Field>
          <Field label="Functional Role">
            <Select options={[{ value: '', label: 'None' }, ...functionalRoleOptions]} value={editForm.functionalRoleId} onChange={(e) => setEditForm({ ...editForm, functionalRoleId: e.target.value })} />
          </Field>
        </div>
        <Field label="Title" required>
          <Input value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} />
        </Field>
        <Field label="Content" required>
          <RichTextEditor value={editForm.content} onChange={(html) => setEditForm({ ...editForm, content: html })} minHeightClass="min-h-[220px]" />
        </Field>
      </Dialog>

      <ESignatureModal
        open={editSignOpen}
        onClose={() => setEditSignOpen(false)}
        title="Sign — Issue JD revision"
        defaultMeaning="Approved"
        requireReason
        onConfirm={async (sig) => { await editMut.mutateAsync(sig); }}
      />

      {/* I6: JD templates are created/edited on a full-page designer route (RichTextEditor + Word/Excel import). */}

      {/* View JD (read-only) */}
      <Dialog
        open={!!viewing}
        onClose={() => setViewing(null)}
        className="max-w-2xl"
        title="Job Description"
        footer={
          <>
            {canPrint && viewing && (
              <Button variant="outline" onClick={() => printJD(viewing)}>
                <Printer className="h-4 w-4" /> Print
              </Button>
            )}
            {canExport && viewing && <Button variant="outline" onClick={() => void downloadDocumentPdf('job-description-export', { id: viewing.id })}>
              Export PDF
            </Button>}
            <Button onClick={() => setViewing(null)}>Close</Button>
          </>
        }
      >
        {viewing && (
          <div className="text-sm">
            {/* Document-style header band */}
            <div className="rounded-t-md border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-base font-semibold uppercase tracking-wide text-slate-800">Job Description</div>
                  <div className="text-xs text-slate-500">{viewing.title}</div>
                </div>
                {/* Version is shown once in the metadata grid below (JD Version). */}
                {workflowBadge(viewing)}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-x border-slate-200 px-4 py-4 text-slate-700 sm:grid-cols-3">
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Employee Name</dt><dd className="font-medium">{jdEmployeeName(viewing)}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Employee Code</dt><dd className="font-medium">{jdEmployeeCode(viewing)}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Department</dt><dd className="font-medium">{jdDepartment(viewing)}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Functional Role</dt><dd className="font-medium">{jdRole(viewing)}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">JD Version</dt><dd className="font-medium">v{viewing.version}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Acknowledged on / by</dt><dd className="font-medium">{viewing.acknowledgedAt ? `${formatDate(viewing.acknowledgedAt)} · ${jdEmployeeName(viewing)}` : 'Not acknowledged'}</dd></div>
            </dl>
            {viewing.acknowledgementComment && <p className="border-x border-slate-200 px-4 pb-3">Employee comment: {viewing.acknowledgementComment}</p>}
            <div className="rounded-b-md border border-slate-200 px-4 py-4">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Job Description Details</div>
              <div className="prose-sm text-slate-700" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(viewing.content ?? '') }} />
            </div>
          </div>
        )}
      </Dialog>

      {/* View JD Template (read-only) */}
      <Dialog
        open={!!viewingTemplate}
        onClose={() => setViewingTemplate(null)}
        className="max-w-2xl"
        title="JD Template — Unassigned"
        footer={<>
          {canPrintTemplate && viewingTemplate && <Button variant="outline" onClick={() => void printDocument('jd-template', templateParams(viewingTemplate))}>View / Print</Button>}
          {canExportTemplate && viewingTemplate && <Button variant="outline" onClick={() => void downloadDocumentPdf('jd-template-export', templateParams(viewingTemplate))}>Export PDF</Button>}
          <Button onClick={() => setViewingTemplate(null)}>Close</Button>
        </>}
      >
        {viewingTemplate && (
          <div className="text-sm">
            <div className="rounded-t-md border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="text-base font-semibold uppercase tracking-wide text-slate-800">JD Template</div>
              <div className="text-xs text-slate-500">{viewingTemplate.title} · v{viewingTemplate.version ?? 1}</div>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-x border-slate-200 px-4 py-4 text-slate-700">
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Functional Role</dt><dd className="font-medium">{viewingTemplate.functionalRoleName ?? (viewingTemplate.functionalRoleId ? frName.get(viewingTemplate.functionalRoleId) ?? '—' : '—')}</dd></div>
              <div><dt className="text-xs uppercase tracking-wide text-slate-400">Department</dt><dd className="font-medium">{viewingTemplate.departmentName ?? (viewingTemplate.departmentId ? deptName.get(viewingTemplate.departmentId) ?? '—' : 'Any')}</dd></div>
            </dl>
            <div className="rounded-b-md border border-slate-200 px-4 py-4">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Template Content</div>
              <div className="prose-sm text-slate-700" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(viewingTemplate.content ?? '') }} />
            </div>
          </div>
        )}
      </Dialog>

      <Dialog open={!!templateHistoryId} onClose={() => setTemplateHistoryId(null)} title="JD Template — Version History" footer={<Button onClick={() => setTemplateHistoryId(null)}>Close</Button>}>
        {historyLoading ? <Spinner /> : historyError ? <p role="alert">Unable to load template history. <Button onClick={() => void reloadHistory()}>Retry</Button></p> : (templateHistory ?? []).map((template) => <div key={template.version} className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
          <span>{template.title} · v{template.version ?? 1}{template.updatedAt ? ` · ${formatDateTime(template.updatedAt)}` : ''}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => { setTemplateHistoryId(null); setViewingTemplate(template); }}>View</Button>
            {canPrintTemplate && <Button variant="outline" size="sm" onClick={() => void printDocument('jd-template', templateParams(template))}>Print</Button>}
            {canExportTemplate && <Button variant="outline" size="sm" onClick={() => void downloadDocumentPdf('jd-template-export', templateParams(template))}>Export PDF</Button>}
          </div>
        </div>)}
      </Dialog>

      {/* Withdraw an assigned JD with a reason and signature. */}
      <ESignatureModal
        open={!!signTarget}
        requireReason
        onClose={() => setSignTarget(null)}
        defaultMeaning="Approved"
        title="Sign — Withdraw JD"
        onConfirm={async (sig) => {
          await signMut.mutateAsync({ sig, reason: sig.reason?.trim() || 'Job description withdrawn' });
        }}
      />

      {/* Detail drawer with signatures */}
      {drawer && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(null)} />
          <div className="relative z-10 h-full w-full max-w-md overflow-y-auto bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
              <h3 className="text-base font-semibold">{drawer.title}</h3>
              <button onClick={() => setDrawer(null)} className="rounded p-1 hover:bg-slate-100" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div className="flex items-center gap-2 text-sm">
                {workflowBadge(drawer)}
                <span className="text-slate-500">v{drawer.version}</span>
              </div>
              <div className="prose-sm text-sm text-slate-700" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(drawer.content ?? '') }} />
              <div>
                <h4 className="mb-2 text-sm font-semibold text-slate-700">Signatures</h4>
                {signatures === undefined ? (
                  <Spinner />
                ) : (signatures as SignatureRecord[]).length ? (
                  <SignatureBlock signatures={signatures as SignatureRecord[]} />
                ) : (
                  <p className="text-sm text-slate-400">No signatures yet.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
