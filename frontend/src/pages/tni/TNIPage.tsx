import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Check, Search, ChevronDown, ChevronRight } from 'lucide-react';
import { tniStatus } from '@izlearn/shared';
import { PageHeader } from '@/components/common/PageHeader';
import { ExportMenu } from '@/components/common/ExportMenu';
import { ReasonForChangeDialog } from '@/components/common/ReasonForChangeDialog';
import { DataTable, Column, type TableSort } from '@/components/common/DataTable';
import { ESignatureModal, ESignaturePayload } from '@/components/common/ESignatureModal';
import { MultiSelect } from '@/components/common/MultiSelect';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Textarea, Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { svc } from '@/services';
import { formatDateTime, personLabel } from '@/lib/format';

interface TNI {
  id: string;
  userFullName?: string;
  topicTitle?: string;
  justification: string;
  status: string;
  createdAt: string;
  isDeleted?: boolean;
}

interface MatrixData {
  designations: { id: string; displayName: string }[];
  topics: { id: string; title: string; topicCode: string; topicNumber?: string | null }[];
  cells: { designationId: string; topicId: string; isRequired: boolean }[];
}

const STATUS_OPTIONS = [...tniStatus.options.map((s) => ({ value: s, label: s })), { value: 'ARCHIVED', label: 'Archived' }];
const emptyForm = { userId: '', topicIds: [] as string[], justification: '' };

/**
 * CR-46/47/49: the role × course requirement matrix. Toggling a cell saves the
 * Required flag; "Assign from matrix" e-signs and creates assignments for every
 * required (role, course) pair. TNI is the primary assignment workflow.
 */
function RequirementMatrix() {
  const qc = useQueryClient();
  const canEdit = useAuthStore((s) => s.hasPermission)('tni', 'edit');
  const canAssign = useAuthStore((s) => s.hasPermission)('tni', 'assign');
  const [signOpen, setSignOpen] = useState(false);
  const [assignLater, setAssignLater] = useState(false);
  const [activateOn, setActivateOn] = useState('');
  const [q, setQ] = useState('');
  // Filter the matrix down to the courses Required for one functional role — answers
  // "which courses is this role assigned?" (the reverse of the per-course view).
  const [roleFilter, setRoleFilter] = useState('');
  // J1: permission-style layout — each course is an expandable card of per-role toggles.
  const [openTopics, setOpenTopics] = useState<Set<string>>(new Set());
  const { data, isLoading } = useQuery({ queryKey: ['tni-matrix'], queryFn: () => svc.tni.matrix() as unknown as Promise<MatrixData> });

  type Cell = { designationId: string; topicId: string; isRequired: boolean };
  const setMut = useMutation({
    mutationFn: (body: Cell) => svc.tni.setRequirement(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tni-matrix'] }),
    onError: (e) => toast.error(apiError(e)),
  });
  const bulkMut = useMutation({
    mutationFn: (cells: Cell[]) => Promise.all(cells.map((c) => svc.tni.setRequirement(c))),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tni-matrix'] }),
    onError: (e) => toast.error(apiError(e)),
  });
  const applyMut = useMutation({
    mutationFn: (sig: ESignaturePayload) => {
      const { reason, ...signature } = sig;
      return svc.tni.applyMatrix({
        reasonForChange: (reason ?? '').trim(),
        activateLater: assignLater || undefined,
        activateOn: assignLater && activateOn ? activateOn : undefined,
        signature,
      });
    },
    onSuccess: (r) => {
      const count = (r as { created?: number })?.created ?? 0;
      toast.success(`${count} assignment(s) created from the matrix.`);
      setSignOpen(false);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  if (isLoading || !data) return <div className="py-8 text-center text-sm text-slate-500">Loading matrix…</div>;

  const reqSet = new Set(data.cells.filter((c) => c.isRequired).map((c) => `${c.designationId}|${c.topicId}`));
  const isRequired = (d: string, t: string) => reqSet.has(`${d}|${t}`);
  const term = q.trim().toLowerCase();
  const topics = data.topics.filter((t) => {
    if (term && !(t.title.toLowerCase().includes(term) || (t.topicNumber || t.topicCode || '').toLowerCase().includes(term))) return false;
    if (roleFilter && !isRequired(roleFilter, t.id)) return false;
    return true;
  });
  const roleFilterOptions = [{ value: '', label: 'All functional roles' }, ...data.designations.map((d) => ({ value: d.id, label: d.displayName }))];
  const roleFilterName = data.designations.find((d) => d.id === roleFilter)?.displayName ?? '';
  const rowCount = (t: string) => data.designations.filter((d) => isRequired(d.id, t)).length;
  const busy = setMut.isPending || bulkMut.isPending;
  const setRow = (topicId: string, on: boolean) => bulkMut.mutate(data.designations.map((d) => ({ designationId: d.id, topicId, isRequired: on })));

  const noRoles = data.designations.length === 0;
  const noTopics = data.topics.length === 0;

  return (
    <div>
      {/* Header: intent + summary + assign controls */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-600">
            Mark which published SOPs/courses are <span className="font-medium text-green-700">Required</span> for each Functional Role, then assign.
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
            <span>{data.designations.length} functional role(s)</span>
            <span>·</span>
            <span>{data.topics.length} topic(s)</span>
            <span>·</span>
            <Badge tone="APPROVED">{reqSet.size} required mapping(s)</Badge>
          </div>
        </div>
        {canAssign && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-slate-600">
              <input type="checkbox" checked={assignLater} onChange={(e) => setAssignLater(e.target.checked)} />
              Assign later
            </label>
            {assignLater && (
              <Input type="date" className="max-w-[150px]" value={activateOn} onChange={(e) => setActivateOn(e.target.value)} title="Activate on (optional)" />
            )}
            <Button onClick={() => setSignOpen(true)} disabled={noTopics || reqSet.size === 0}>
              {assignLater ? 'Schedule assignment' : 'Assign from matrix'}
            </Button>
          </div>
        )}
      </div>

      {/* Toolbar: search + role filter + legend */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-md border border-slate-300 px-2 py-1.5">
            <Search className="h-4 w-4 text-slate-400" />
            <input className="bg-transparent text-sm outline-none" placeholder="Filter courses…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select className="w-56" options={roleFilterOptions} value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} />
          {roleFilter && (
            <span className="text-xs text-slate-500">
              {topics.length} course(s) required for <span className="font-medium text-slate-700">{roleFilterName}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1"><span className="inline-flex h-4 w-4 items-center justify-center rounded bg-green-100 text-green-700"><Check className="h-3 w-3" /></span> Required</span>
          <span className="inline-flex items-center gap-1"><span className="inline-flex h-4 w-4 items-center justify-center rounded bg-slate-100 text-slate-400">–</span> Not required</span>
        </div>
      </div>

      {noRoles ? (
        <p className="py-8 text-center text-sm text-slate-500">No Functional Roles defined. Add them under Master Setup → Functional Roles first.</p>
      ) : noTopics ? (
        <p className="py-8 text-center text-sm text-slate-500">No published courses yet.</p>
      ) : topics.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">
          {roleFilter
            ? `No courses are marked Required for ${roleFilterName} yet.`
            : 'No courses match your filter.'}
        </p>
      ) : (
        // J1: permission-matrix style — each course is a card; expand to toggle Required per functional role.
        <div className="max-h-[65vh] space-y-2 overflow-y-auto pr-1">
          {topics.map((t) => {
            const isOpen = openTopics.has(t.id);
            const count = rowCount(t.id);
            return (
              <div key={t.id} className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between gap-2 px-3 py-2">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => setOpenTopics((s) => { const n = new Set(s); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })}
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" /> : <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />}
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-800">{t.title}</span>
                      <span className="block font-mono text-[10px] text-slate-400">{t.topicNumber || t.topicCode}</span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone={count > 0 ? 'APPROVED' : 'default'}>{count}/{data.designations.length} roles</Badge>
                    {canEdit && (
                      <div className="flex gap-1 text-[10px]">
                        <button type="button" disabled={busy} className="rounded px-1 text-primary hover:underline disabled:opacity-50" onClick={() => setRow(t.id, true)}>All</button>
                        <span className="text-slate-300">|</span>
                        <button type="button" disabled={busy} className="rounded px-1 text-slate-400 hover:underline disabled:opacity-50" onClick={() => setRow(t.id, false)}>None</button>
                      </div>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <div className="grid gap-2 border-t border-slate-100 p-3 sm:grid-cols-2 lg:grid-cols-3">
                    {data.designations.map((d) => {
                      const req = isRequired(d.id, t.id);
                      return (
                        <button
                          key={d.id}
                          type="button"
                          disabled={!canEdit || busy}
                          onClick={() => setMut.mutate({ designationId: d.id, topicId: t.id, isRequired: !req })}
                          className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors disabled:opacity-60 ${
                            req ? 'border-green-300 bg-green-50' : 'border-slate-200 bg-slate-50/50 hover:bg-slate-100'
                          }`}
                          title={req ? 'Required — click to clear' : 'Not required — click to set required'}
                        >
                          <span className="min-w-0 truncate text-sm text-slate-700">{d.displayName}</span>
                          <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${req ? 'border-green-300 bg-green-100 text-green-700' : 'border-slate-200 bg-white text-slate-300'}`}>
                            {req ? <Check className="h-4 w-4" /> : <span className="text-xs">–</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {topics.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-slate-400">No topics match "{q}".</p>
          )}
        </div>
      )}

      <ESignatureModal
        open={signOpen}
        onClose={() => setSignOpen(false)}
        title="Sign — assign training from matrix"
        defaultMeaning="Approved"
        requireReason
        onConfirm={async (sig) => { await applyMut.mutateAsync(sig); }}
      />
    </div>
  );
}

export default function TNIPage() {
  const qc = useQueryClient();
  // New TNI → Create; edit / withdraw / archive / restore → Edit (as the API enforces).
  const canCreate = useAuthStore((s) => s.hasPermission)('tni', 'create');
  const canWrite = useAuthStore((s) => s.hasPermission)('tni', 'edit');
  const canApprove = useAuthStore((s) => s.hasPermission)('tni', 'approve');
  const canExport = useAuthStore((s) => s.hasPermission)('tni', 'export');
  const canPrint = useAuthStore((s) => s.hasPermission)('tni', 'print');

  const [view, setView] = useState<'requests' | 'matrix'>('requests');
  const [page, setPage] = useState(1);
  const [tableSort, setTableSort] = useState<TableSort | null>(null);
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [decision, setDecision] = useState<{ tni: TNI; type: 'APPROVE' | 'REJECT' } | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const [dueDate, setDueDate] = useState('');
  // Edit (pending justification) + withdraw/archive a TNI.
  const [editTni, setEditTni] = useState<TNI | null>(null);
  const [editJustification, setEditJustification] = useState('');
  const [editReason, setEditReason] = useState('');
  const [archiveTni, setArchiveTni] = useState<TNI | null>(null);

  // The New TNI pickers come from TNI's own lookups (guarded by Create TNI), not from the
  // Users / Courses modules — so a TNI creator needs no access to those modules.
  const { data: people } = useQuery({ queryKey: ['lookups', 'tni', 'people'], queryFn: () => svc.lookups.people('tni'), enabled: canCreate });
  const { data: courses } = useQuery({ queryKey: ['lookups', 'tni', 'courses'], queryFn: () => svc.lookups.courses('tni'), enabled: canCreate });
  const userOptions = (people ?? []).map((u) => ({
    value: u.id,
    label: `${personLabel(u.fullName, u.employeeId)}${u.department ? ` · ${u.department}` : ''}`,
  }));
  const topicOptions = (courses ?? []).map((t) => ({ value: t.id, label: `${t.code} – ${t.title}` }));

  const { data, isLoading } = useQuery({
    queryKey: ['tni', { page, status, tableSort }],
    queryFn: () => svc.tni.list({ page, status: status || undefined, sortBy: tableSort?.key, sortDir: tableSort?.direction }),
  });

  /** Print every TNI matching the current status filter (server-rendered). */
  function printList() {
    void printDocument('tni', { status });
  }

  const createMut = useMutation({
    mutationFn: () => svc.tni.create({ userId: form.userId, topicIds: form.topicIds, justification: form.justification }),
    onSuccess: (r) => {
      const count = (r as { created?: number })?.created ?? 0;
      toast.success(count > 1 ? `${count} training needs submitted` : 'TNI submitted');
      qc.invalidateQueries({ queryKey: ['tni'] });
      setCreating(false);
      setForm(emptyForm);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const decideMut = useMutation({
    mutationFn: (sig: ESignaturePayload) =>
      svc.tni.decide(decision!.tni.id, {
        decision: decision!.type,
        dueDate: decision!.type === 'APPROVE' && dueDate ? dueDate : undefined,
        signature: sig,
      }),
    onSuccess: () => {
      toast.success('Decision recorded');
      qc.invalidateQueries({ queryKey: ['tni'] });
      // L-J6: clear the decision dialog + its state so it doesn't linger behind the modal.
      setDecision(null);
      setDueDate('');
      setSignOpen(false);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  // Editing and archiving a TNI both carry a mandatory reason for change (21 CFR Part 11);
  // the server rejects either without one, so it is collected in the dialogs below.
  const editMut = useMutation({
    mutationFn: () => svc.tni.update(editTni!.id, { justification: editJustification.trim(), reasonForChange: editReason.trim() }),
    onSuccess: () => {
      toast.success('TNI updated');
      qc.invalidateQueries({ queryKey: ['tni'] });
      setEditTni(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const archiveMut = useMutation({
    mutationFn: (reason: string) => svc.tni.remove(archiveTni!.id, reason),
    onSuccess: () => {
      toast.success(archiveTni?.status === 'PENDING' ? 'TNI withdrawn' : 'TNI archived');
      qc.invalidateQueries({ queryKey: ['tni'] });
      setArchiveTni(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const restoreMut = useMutation({
    mutationFn: (tniId: string) => svc.tni.restore(tniId),
    onSuccess: () => {
      toast.success('TNI restored');
      qc.invalidateQueries({ queryKey: ['tni'] });
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const columns: Column<TNI>[] = [
    { key: 'user', header: 'User', render: (r) => <span className="font-medium text-slate-800">{r.userFullName ?? '—'}</span> },
    { key: 'topic', header: 'Course', render: (r) => r.topicTitle ?? '—' },
    { key: 'justification', header: 'Justification', render: (r) => <span className="text-slate-600">{r.justification}</span> },
    { key: 'status', header: 'Status', sortKey: 'status', render: (r) => <Badge tone={r.status}>{r.status}</Badge> },
    { key: 'createdAt', header: 'Requested', sortKey: 'createdAt', render: (r) => formatDateTime(r.createdAt) },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) =>
        r.isDeleted ? (
          // Archived view: the only action is Restore (brings it back to the active list).
          canWrite ? (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" onClick={() => restoreMut.mutate(r.id)} disabled={restoreMut.isPending}>
                Restore
              </Button>
            </div>
          ) : null
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            {canApprove && r.status === 'PENDING' && (
              <>
                <Button size="sm" onClick={() => { setDueDate(''); setDecision({ tni: r, type: 'APPROVE' }); }}>
                  Approve
                </Button>
                <Button size="sm" variant="danger" onClick={() => { setDecision({ tni: r, type: 'REJECT' }); setSignOpen(true); }}>
                  Reject
                </Button>
              </>
            )}
            {canWrite && r.status !== 'REJECTED' && (
              <Button size="sm" variant="outline" onClick={() => { setEditTni(r); setEditJustification(r.justification ?? ''); }}>
                Edit
              </Button>
            )}
            {/* Withdraw a pending TNI; Archive a decided one — both soft-delete (record kept). */}
            {canWrite && (
              <Button size="sm" variant="outline" onClick={() => setArchiveTni(r)}>
                {r.status === 'PENDING' ? 'Withdraw' : 'Archive'}
              </Button>
            )}
          </div>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Training Needs Identification"
        description="Identify and approve role-based training needs — the primary assignment workflow"
        actions={
          <div className="flex flex-wrap gap-2">
            {/* Platform-standard export control. CSV is produced server-side so it covers every
                row matching the current filter, not just the page on screen; print renders the
                loaded rows through the shared print helper. */}
            {view === 'requests' && (canExport || canPrint) && (
              <ExportMenu
                formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
                onSelect={(f) => {
                  const params = { status: status || undefined };
                  if (f === 'print') return printList();
                  if (f === 'pdf') return void downloadDocumentPdf('tni', params);
                  return void svc.tni
                    .exportTable({ ...params, format: f === 'excel' ? 'xlsx' : 'csv' })
                    .catch((e) => toast.error(apiError(e)));
                }}
              />
            )}
            {canCreate && view === 'requests' && (
              <Button onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" /> New TNI
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 flex gap-2 border-b border-slate-200">
        <button
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${view === 'requests' ? 'border-primary text-primary' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setView('requests')}
        >
          Requests
        </button>
        <button
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${view === 'matrix' ? 'border-primary text-primary' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setView('matrix')}
        >
          Requirement Matrix
        </button>
      </div>

      {view === 'matrix' && <RequirementMatrix />}

      {view === 'requests' && (
      <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="max-w-[180px]"
          options={STATUS_OPTIONS}
          placeholder="All statuses"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <DataTable<TNI>
        columns={columns}
        rows={(data?.data ?? []) as unknown as TNI[]}
        loading={isLoading}
        page={data?.page}
        pageSize={data?.pageSize}
        total={data?.total}
        onPageChange={setPage}
        sort={tableSort}
        onSortChange={(next) => { setTableSort(next); setPage(1); }}
        emptyText="No TNIs found."
      />

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New Training Need"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)} disabled={createMut.isPending}>
              Cancel
            </Button>
            <Button onClick={() => createMut.mutate()} disabled={createMut.isPending || !form.userId || form.topicIds.length === 0 || !form.justification}>
              {createMut.isPending ? 'Saving…' : 'Submit'}
            </Button>
          </>
        }
      >
        <Field label="User" required>
          <Select options={userOptions} placeholder="Select user…" value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })} />
        </Field>
        {/* J2: multiple topics — one TNI row is created per selected topic. */}
        <Field label="Courses" required>
          <MultiSelect options={topicOptions} value={form.topicIds} onChange={(topicIds) => setForm({ ...form, topicIds })} placeholder="Search courses…" />
        </Field>
        <Field label="Justification" required>
          <Textarea value={form.justification} onChange={(e) => setForm({ ...form, justification: e.target.value })} placeholder="Why is this training required?" />
        </Field>
      </Dialog>

      {/* Approve: capture optional due date before signing. */}
      <Dialog
        open={!!decision && decision.type === 'APPROVE'}
        onClose={() => setDecision(null)}
        title="Approve TNI"
        onSubmit={() => setSignOpen(true)}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDecision(null)}>
              Cancel
            </Button>
            <Button type="submit">Continue to sign</Button>
          </>
        }
      >
        <p className="mb-3 text-xs text-slate-500">Approving activates the training assignment. An electronic signature is required.</p>
        <Field label="Due date (optional)">
          <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
      </Dialog>

      <ESignatureModal
        open={signOpen}
        onClose={() => {
          setSignOpen(false);
          setDecision(null);
        }}
        defaultMeaning={decision?.type === 'REJECT' ? 'Rejected' : 'Approved'}
        title={decision?.type === 'REJECT' ? 'Sign — Reject TNI' : 'Sign — Approve TNI'}
        onConfirm={async (sig) => { await decideMut.mutateAsync(sig); }}
      />

      {/* Edit a TNI — full details: User + Topic shown (read-only context), Justification editable. */}
      <Dialog
        open={!!editTni}
        onClose={() => setEditTni(null)}
        title="Edit Training Need"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditTni(null)} disabled={editMut.isPending}>Cancel</Button>
            <Button onClick={() => editMut.mutate()} disabled={editMut.isPending || !editJustification.trim() || editReason.trim().length < 5}>
              {editMut.isPending ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="mb-3 grid grid-cols-2 gap-3 text-sm">
          <div><div className="text-xs text-slate-500">User</div><div className="font-medium text-slate-800">{editTni?.userFullName ?? '—'}</div></div>
          <div><div className="text-xs text-slate-500">Course</div><div className="font-medium text-slate-800">{editTni?.topicTitle ?? '—'}</div></div>
          <div><div className="text-xs text-slate-500">Status</div><div><Badge tone={editTni?.status ?? 'default'}>{editTni?.status}</Badge></div></div>
        </div>
        <Field label="Justification" required>
          <Textarea value={editJustification} onChange={(e) => setEditJustification(e.target.value)} />
        </Field>
        {/* Mandatory reason for change — enforced server-side on this endpoint. */}
        <Field label="Reason for change" required>
          <Textarea value={editReason} onChange={(e) => setEditReason(e.target.value)} placeholder="Describe why this change is being made…" />
        </Field>
      </Dialog>

      {/* Withdraw / Archive a TNI (soft-delete, record kept). Uses the shared reason dialog
          because the server now requires a reason for change on this action. */}
      <ReasonForChangeDialog
        open={!!archiveTni}
        onClose={() => setArchiveTni(null)}
        title={archiveTni?.status === 'PENDING' ? 'Withdraw this TNI?' : 'Archive this TNI?'}
        onConfirm={async (reason) => { await archiveMut.mutateAsync(reason); }}
      />
      </>
      )}
    </div>
  );
}
