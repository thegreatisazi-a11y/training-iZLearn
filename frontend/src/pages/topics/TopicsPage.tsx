import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Eye, Pencil, Archive, Download, Printer, Trash2, RotateCcw, Copy } from 'lucide-react';
import { trainingType } from '@izlearn/shared';
import { PageHeader } from '@/components/common/PageHeader';
import { ExportMenu } from '@/components/common/ExportMenu';
import { DataTable, Column, type TableSort } from '@/components/common/DataTable';
import { ESignatureModal, type ESignaturePayload } from '@/components/common/ESignatureModal';
import { ReasonForChangeDialog } from '@/components/common/ReasonForChangeDialog';
import { CloneCourseDialog } from '@/components/common/CloneCourseDialog';
import { MultiSelect } from '@/components/common/MultiSelect';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Textarea, Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { todayInput, personLabel } from '@/lib/format';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { downloadCsv } from '@/lib/csv';
import { svc } from '@/services';
import { exportFilename } from '@izlearn/shared';

interface Topic {
  id: string;
  topicCode: string;
  topicNumber?: string | null;
  title: string;
  trainingType: string;
  trainingTypes?: string[];
  status: string;
  durationMinutes: number;
  passingScorePercent: number;
  maxAttempts: number;
  /** False for a reading course — its pass mark and attempt limit are unused placeholders. */
  requiresAssessment?: boolean;
  currentVersion: number;
  isActive: boolean;
}

/** Fallback picker options, used only when the Training Type master cannot be read. */
const TRAINING_TYPE_FALLBACK = trainingType.options.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }));

const STATUS_TONE: Record<string, 'APPROVED' | 'PENDING' | 'WAIVED'> = {
  PUBLISHED: 'APPROVED',
  DRAFT: 'PENDING',
  UNDER_REVIEW: 'PENDING',
  ARCHIVED: 'WAIVED',
};

const STATUS_FILTERS = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'ARCHIVED', label: 'Archived / Obsolete' },
  { value: 'ALL', label: 'All' },
];

const emptyForm = {
  title: '',
  topicNumber: '',
  description: '',
  // Left empty on purpose: the picker offers only ACTIVE training types, so nothing
  // may be preselected (a hard-coded default could be an inactive type). Save is
  // gated on at least one being chosen.
  trainingTypes: [] as string[],
  departmentId: '',
  designationId: '',
  designationIds: [] as string[],
  durationMinutes: '',
  passingScorePercent: '',
  maxAttempts: '',
  questionLimit: '',
  refresherIntervalMonths: '',
  materialViewSeconds: '',
  effectiveDate: '',
  reviewDate: '',
  dueDate: '',
  // Mirror the edit form so create/edit expose the same fields (item 2).
  requiresAssessment: true, // CR-41: false = SOP, completes via read + T&C
  assessmentTimeMinutes: '', // CR-38: countdown limit (blank = no timer)
  sequenceIndex: '', // CR-29
  signatories: [] as { userId: string; role: string; date: string }[], // CR-T9
  randomizeQuestions: true,
  showExplanations: true,
  blockAfterMaxAttempts: true,
};

export default function TopicsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useAuthStore((s) => s.hasPermission);
  const defaultQuestionCount = useAuthStore((s) => s.settings.defaultQuestionCount);
  const canCreate = can('courseManagement', 'create');
  const canEdit = can('courseManagement', 'edit');
  const canArchive = can('courseManagement', 'archive');
  const canExport = can('courseManagement', 'export');
  const canPrint = can('courseManagement', 'print');
  const canClone = can('courseManagement', 'clone');
  const [cloneTarget, setCloneTarget] = useState<{ id: string; title: string; topicCode?: string | null } | null>(null);

  const [page, setPage] = useState(1);
  const [tableSort, setTableSort] = useState<TableSort | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [archiveTarget, setArchiveTarget] = useState<Topic | null>(null);
  // Restore an archived course back to Draft (e-signed).
  const [restoreTarget, setRestoreTarget] = useState<Topic | null>(null);
  // G5: a course may be deleted only before it is published.
  const [deleteTarget, setDeleteTarget] = useState<Topic | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['topics', { page, search, statusFilter, tableSort }],
    queryFn: () => svc.topics.list({ page, search: search || undefined, status: statusFilter, sortBy: tableSort?.key, sortDir: tableSort?.direction }),
  });
  const courseLookups = useQuery({
    queryKey: ['course-form-lookups'],
    queryFn: () => svc.topics.formLookups(),
    enabled: creating,
  });
  const desigOptions = (courseLookups.data?.functionalRoles ?? []).map((d) => ({ value: d.id, label: d.displayName }));
  const activeTypeOptions = (courseLookups.data?.trainingTypes ?? []).map((t) => ({ value: t.code, label: t.displayName }));
  const typeOptions = activeTypeOptions;
  // Map a training-type code → its display label (falls back to the raw code, spaced).
  const typeLabelMap = new Map([...TRAINING_TYPE_FALLBACK, ...activeTypeOptions].map((o) => [o.value, o.label]));
  const typeLabels = (r: Topic) => {
    const codes = r.trainingTypes && r.trainingTypes.length ? r.trainingTypes : [r.trainingType];
    return codes.filter(Boolean).map((c) => typeLabelMap.get(c) ?? c.replace(/_/g, ' ')).join(', ');
  };

  const signatoryOptions = (courseLookups.data?.signatories ?? []).map((u) => ({ value: u.id, label: `${personLabel(u.fullName, u.employeeId)}` }));

  // Item 3: a signatory signs on or before today (never a future date); a course due
  // date is a deadline, so it must not already have passed. Enforced on the inputs
  // (min/max) and again here, because a date input can still be typed into.
  const today = todayInput();
  const hasFutureSignatoryDate = form.signatories.some((s) => s.date && s.date > today);
  const hasPastDueDate = !!form.dueDate && form.dueDate < today;

  const createMut = useMutation({
    mutationFn: (status: 'DRAFT' | 'PUBLISHED') =>
      svc.topics.create({
        title: form.title,
        topicNumber: form.topicNumber || undefined,
        description: form.description || undefined,
        trainingType: form.trainingTypes[0] ?? trainingType.options[0],
        trainingTypes: form.trainingTypes,
        status,
        departmentId: form.departmentId || undefined,
        designationIds: form.designationIds,
        durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : undefined,
        // Omitted entirely when blank (a reading course): Number('') is 0, which the schema either
        // rejects as below the minimum or would store as a real "0% to pass".
        passingScorePercent: form.requiresAssessment && form.passingScorePercent ? Number(form.passingScorePercent) : undefined,
        maxAttempts: form.requiresAssessment && form.maxAttempts ? Number(form.maxAttempts) : undefined,
        questionLimit: form.requiresAssessment && form.questionLimit ? Number(form.questionLimit) : undefined,
        randomizeQuestions: form.randomizeQuestions,
        showExplanations: form.showExplanations,
        blockAfterMaxAttempts: form.blockAfterMaxAttempts,
        refresherIntervalMonths: form.refresherIntervalMonths ? Number(form.refresherIntervalMonths) : undefined,
        requiresAssessment: form.requiresAssessment,
        assessmentTimeMinutes: form.requiresAssessment && form.assessmentTimeMinutes ? Number(form.assessmentTimeMinutes) : undefined,
        materialViewSeconds: form.materialViewSeconds ? Number(form.materialViewSeconds) : undefined,
        effectiveDate: form.effectiveDate || undefined,
        reviewDate: form.reviewDate || undefined,
        dueDate: form.dueDate || undefined,
        sequenceIndex: form.sequenceIndex ? Number(form.sequenceIndex) : undefined,
        signatories: form.signatories.filter((s) => s.userId),
      }),
    onSuccess: (_d, status) => {
      toast.success(status === 'PUBLISHED' ? 'Course created & published' : 'Draft course created');
      qc.invalidateQueries({ queryKey: ['topics'] });
      setCreating(false);
      setForm(emptyForm);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const archiveMut = useMutation({
    mutationFn: (signature: ESignaturePayload) => {
      const { reason, ...sig } = signature;
      return svc.topics.updateStatus(archiveTarget!.id, { status: 'ARCHIVED', reasonForChange: (reason ?? '').trim(), signature: sig });
    },
    onSuccess: () => {
      toast.success('Course archived — moved to Archived/Obsolete and hidden from active courses');
      qc.invalidateQueries({ queryKey: ['topics'] });
      setArchiveTarget(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  // Restore an archived course → returns it to Draft (e-signed, reason captured).
  const restoreMut = useMutation({
    mutationFn: (signature: ESignaturePayload) => {
      const { reason, ...sig } = signature;
      return svc.topics.updateStatus(restoreTarget!.id, { status: 'DRAFT', reasonForChange: (reason ?? '').trim(), signature: sig });
    },
    onSuccess: () => {
      toast.success('Course restored to Draft.');
      qc.invalidateQueries({ queryKey: ['topics'] });
      setRestoreTarget(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  // G5: delete a not-yet-published course (controlled — reason for change required).
  const deleteMut = useMutation({
    mutationFn: (reason: string) => svc.topics.remove(deleteTarget!.id, reason),
    onSuccess: () => {
      toast.success('Course deleted');
      qc.invalidateQueries({ queryKey: ['topics'] });
      setDeleteTarget(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const rows = (data?.data ?? []) as unknown as Topic[];

  function exportOne(r: Topic) {
    downloadCsv(
      exportFilename(`course-${r.topicNumber || r.topicCode}`, 'csv'),
      ['Field', 'Value'],
      [
        ['SOP No.', r.topicNumber || r.topicCode],
        ['Title', r.title],
        ['Type', typeLabels(r)],
        ['Duration (min)', r.durationMinutes],
        ['Pass %', r.passingScorePercent],
        ['Max Attempts', r.maxAttempts],
        ['Version', `v${r.currentVersion}`],
        ['Status', r.status],
      ],
    );
  }

  function printList() {
    void printDocument('courses', { search, status: statusFilter });
  }

  function printOne(r: Topic) {
    void printDocument('course', { id: r.id });
  }

  const columns: Column<Topic>[] = [
    { key: 'topicNumber', header: 'SOP No.', sortKey: 'topicNumber', render: (r) => <span className="font-mono text-xs">{r.topicNumber || r.topicCode}</span> },
    {
      key: 'title',
      header: 'Title',
      sortKey: 'title',
      render: (r) => (
        <button className="text-left font-medium text-primary hover:underline" onClick={() => navigate(`/courses/${r.id}`)}>
          {r.title}
        </button>
      ),
    },
    { key: 'trainingType', header: 'Type', sortKey: 'trainingType', render: (r) => typeLabels(r) },
    { key: 'durationMinutes', header: 'Duration (min)', sortKey: 'durationMinutes' },
    // A reading course has no assessment, so its stored pass mark and attempt limit are unused
    // placeholders — showing them as "0%" and "1" would read as real settings.
    { key: 'passingScorePercent', header: 'Pass %', render: (r) => (r.requiresAssessment === false ? '—' : `${r.passingScorePercent}%`) },
    { key: 'maxAttempts', header: 'Max Attempts', render: (r) => (r.requiresAssessment === false ? '—' : r.maxAttempts) },
    { key: 'currentVersion', header: 'Version', sortKey: 'currentVersion', render: (r) => `v${r.currentVersion}` },
    { key: 'topicStatus', header: 'Status', sortKey: 'status', render: (r) => <Badge tone={STATUS_TONE[r.status] ?? 'default'}>{(r.status || 'DRAFT').charAt(0) + (r.status || 'DRAFT').slice(1).toLowerCase()}</Badge> },
    {
      key: 'actions',
      header: 'Actions',
      className: 'text-right',
      render: (r) => {
        const isArchived = r.status === 'ARCHIVED';
        return (
          <div className="flex flex-wrap justify-end gap-1">
            <Button size="sm" variant="ghost" title="View" onClick={() => navigate(`/courses/${r.id}`)}><Eye className="h-4 w-4" /></Button>
            {canEdit && !isArchived && <Button size="sm" variant="ghost" title="Edit" onClick={() => navigate(`/courses/${r.id}?edit=1`)}><Pencil className="h-4 w-4" /></Button>}
            {/* G2/G3: full-course "Revise" removed — Archive only; material changes auto-version. */}
            {canArchive && !isArchived && <Button size="sm" variant="ghost" title="Archive" onClick={() => setArchiveTarget(r)}><Archive className="h-4 w-4" /></Button>}
            {/* Restore an archived course back to Draft. */}
            {canArchive && isArchived && <Button size="sm" variant="ghost" title="Restore to Draft" onClick={() => setRestoreTarget(r)}><RotateCcw className="h-4 w-4" /></Button>}
            {/* G5: delete is allowed only before the course is published. */}
            {canArchive && (r.status === 'DRAFT' || r.status === 'UNDER_REVIEW') && (
              <Button size="sm" variant="ghost" title="Delete" onClick={() => setDeleteTarget(r)}><Trash2 className="h-4 w-4 text-red-600" /></Button>
            )}
            {canClone && <Button size="sm" variant="ghost" title="Clone as a new draft" onClick={() => setCloneTarget(r)}><Copy className="h-4 w-4" /></Button>}
            {canExport && <Button size="sm" variant="ghost" title="Export (CSV)" onClick={() => exportOne(r)}><Download className="h-4 w-4" /></Button>}
            {canPrint && <Button size="sm" variant="ghost" title="Print" onClick={() => printOne(r)}><Printer className="h-4 w-4" /></Button>}
          </div>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title="Training Courses"
        description="Controlled course catalogue"
        actions={
          <div className="flex flex-wrap gap-2">
            {(canExport || canPrint) && (
              <ExportMenu
                formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
                onSelect={(f) => {
                  const params = { status: statusFilter, search: search || undefined };
                  if (f === 'print') return printList();
                  // PDF is the same server-rendered document as Print, downloaded instead.
                  if (f === 'pdf') return void downloadDocumentPdf('courses', params);
                  return void svc.topics
                    .exportTable({ ...params, format: f === 'excel' ? 'xlsx' : 'csv' })
                    .catch((e) => toast.error(apiError(e)));
                }}
              />
            )}
            {canCreate && (
              <Button onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" /> New Topic
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder="Search courses…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="max-w-[14rem]"
          options={STATUS_FILTERS}
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <DataTable<Topic>
        columns={columns}
        rows={rows}
        loading={isLoading}
        page={data?.page}
        pageSize={data?.pageSize}
        total={data?.total}
        onPageChange={setPage}
        sort={tableSort}
        onSortChange={(next) => { setTableSort(next); setPage(1); }}
        emptyText="No courses found."
      />

      {/* Archive (e-signature + reason) */}
      <CloneCourseDialog course={cloneTarget} onClose={() => setCloneTarget(null)} />
      <ESignatureModal
        open={!!archiveTarget}
        onClose={() => setArchiveTarget(null)}
        onConfirm={async (sig) => { await archiveMut.mutateAsync(sig); }}
        title={`Archive "${archiveTarget?.title ?? ''}" (e-signature required)`}
        defaultMeaning="Performed"
        requireReason
      />

      {/* Restore archived course → Draft (e-signature + reason) */}
      <ESignatureModal
        open={!!restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onConfirm={async (sig) => { await restoreMut.mutateAsync(sig); }}
        title={`Restore "${restoreTarget?.title ?? ''}" to Draft (e-signature required)`}
        defaultMeaning="Performed"
        requireReason
      />

      {/* G5: delete a not-yet-published course (reason for change required) */}
      <ReasonForChangeDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async (reason) => { await deleteMut.mutateAsync(reason); }}
        title={`Delete "${deleteTarget?.title ?? ''}"`}
      />

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New Training Course"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)} disabled={createMut.isPending}>
              Cancel
            </Button>
            {/* Page 8: only Save as Draft on creation; publishing happens via the controlled signatory workflow afterwards. */}
            <Button
              onClick={() => createMut.mutate('DRAFT')}
              disabled={
                createMut.isPending || courseLookups.isPending || courseLookups.isError ||
                !form.title ||
                form.trainingTypes.length === 0 ||
                // The pass mark and attempt limit apply only to an assessment; a reading course has
                // nothing to score or attempt, so neither is required there.
                (form.requiresAssessment && (!form.passingScorePercent || !form.maxAttempts)) ||
                hasFutureSignatoryDate ||
                hasPastDueDate
              }
            >
              {createMut.isPending ? 'Saving…' : 'Save as Draft'}
            </Button>
          </>
        }
      >
        <p className="mb-3 text-xs text-slate-500">The course code is generated automatically and locked once created. Drafts are hidden from trainees until published.</p>
        {courseLookups.isError && (
          <p role="alert" className="mb-3 text-sm text-red-600">
            Unable to load course options and signatories. {apiError(courseLookups.error)}{' '}
            <button type="button" className="underline" onClick={() => courseLookups.refetch()}>Retry</button>
          </p>
        )}
        <Field label="Title" required>
          <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </Field>
        <Field label="SOP Number (optional)">
          <Input value={form.topicNumber} onChange={(e) => setForm({ ...form, topicNumber: e.target.value })} placeholder="e.g. QA-SOP-014" />
        </Field>
        <Field label="Description">
          <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Training Type(s)" required>
            <MultiSelect
              options={typeOptions}
              value={form.trainingTypes}
              onChange={(trainingTypes) => setForm({ ...form, trainingTypes })}
              placeholder="Select training type(s)…"
              heightClass="h-32"
              emptyText={courseLookups.isLoading ? 'Loading…' : 'No active training types'}
            />
          </Field>
          <Field label="Functional Role(s) (optional)" hint="Eligibility/assignment is driven by Functional Role, TNI and JD.">
            <MultiSelect options={desigOptions} value={form.designationIds} onChange={(designationIds) => setForm({ ...form, designationIds })} placeholder="Search functional roles…" heightClass="h-32" />
          </Field>
        </div>
        {/* This checkbox governs whether the three assessment fields below are required at all, so
            it is asked FIRST — the fields then visibly enable/disable in response to it. */}
        <div className="grid grid-cols-2 items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.requiresAssessment} onChange={(e) => setForm({ ...form, requiresAssessment: e.target.checked })} /> Requires assessment (uncheck for reading courses)
          </label>
          <Field label="Assessment time limit (min)" hint="Blank = no timer.">
            <Input type="number" min={1} value={form.assessmentTimeMinutes} disabled={!form.requiresAssessment} onChange={(e) => setForm({ ...form, assessmentTimeMinutes: e.target.value })} />
          </Field>
        </div>
        {/* A reading course has no assessment, so a pass mark, an attempt limit and a question
            count have nothing to apply to — they are disabled and not required. */}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Passing Score %" required={form.requiresAssessment}>
            <Input
              type="number"
              min={0}
              max={100}
              value={form.passingScorePercent}
              disabled={!form.requiresAssessment}
              onChange={(e) => setForm({ ...form, passingScorePercent: e.target.value })}
            />
          </Field>
          <Field label="Max Attempts" required={form.requiresAssessment}>
            <Input
              type="number"
              min={1}
              value={form.maxAttempts}
              disabled={!form.requiresAssessment}
              onChange={(e) => setForm({ ...form, maxAttempts: e.target.value })}
            />
          </Field>
          <Field label="Question Limit">
            <Input
              type="number"
              min={1}
              value={form.questionLimit}
              disabled={!form.requiresAssessment}
              onChange={(e) => setForm({ ...form, questionLimit: e.target.value })}
              placeholder={`default (${defaultQuestionCount})`}
            />
          </Field>
        </div>
        {/* CR-T9: structured signatories (User · Prepared/Reviewed/Approved · Date) — auto-completed on publish, they don't take the course. */}
        <div className="mt-1">
          <div className="mb-1 flex items-center justify-between">
            <span className="iz-label">Signatories</span>
            <Button size="sm" variant="outline" onClick={() => setForm((f) => ({ ...f, signatories: [...f.signatories, { userId: '', role: 'PREPARED', date: '' }] }))}>
              <Plus className="h-4 w-4" /> Add signatory
            </Button>
          </div>
          {form.signatories.length === 0 && (
            <p className="text-xs text-slate-400">Signatories are auto-marked complete on publish and don't take the course.</p>
          )}
          <div className="space-y-2">
            {form.signatories.map((s, i) => (
              <div key={i} className="grid grid-cols-[1fr_150px_150px_auto] items-center gap-2">
                <Select placeholder="Select user…" options={signatoryOptions} value={s.userId} onChange={(e) => setForm((f) => ({ ...f, signatories: f.signatories.map((x, j) => (j === i ? { ...x, userId: e.target.value } : x)) }))} />
                <Select options={[{ value: 'PREPARED', label: 'Prepared' }, { value: 'REVIEWED', label: 'Reviewed' }, { value: 'APPROVED', label: 'Approved' }]} value={s.role} onChange={(e) => setForm((f) => ({ ...f, signatories: f.signatories.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)) }))} />
                <Input
                  type="date"
                  max={today}
                  className={s.date && s.date > today ? 'border-red-500' : undefined}
                  value={s.date}
                  onChange={(e) => setForm((f) => ({ ...f, signatories: f.signatories.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)) }))}
                />
                <button type="button" className="text-red-600" aria-label="Remove signatory" onClick={() => setForm((f) => ({ ...f, signatories: f.signatories.filter((_, j) => j !== i) }))}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          {hasFutureSignatoryDate && <p className="mt-1 text-xs text-red-600">A signatory date cannot be in the future.</p>}
        </div>
        <div className="mb-1 mt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Advanced (optional)</div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Duration (minutes)" hint="Optional. Auto-recalculated from material reading time once set.">
            <Input type="number" min={0} value={form.durationMinutes} onChange={(e) => setForm({ ...form, durationMinutes: e.target.value })} placeholder="e.g. 30" />
          </Field>
          <Field label="Effective Date">
            <Input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} />
          </Field>
          <Field
            label="Due Date"
            hint="Optional. Default completion deadline applied when this course is assigned (not to new-joiner auto-assignments)."
            error={hasPastDueDate ? 'The due date cannot be in the past.' : undefined}
          >
            <Input
              type="date"
              min={today}
              className={hasPastDueDate ? 'border-red-500' : undefined}
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
            />
          </Field>
          {/* Drives the "Refresher Due" flow: on completion the assignment is stamped with
              completion + this many months, and the nightly job then re-assigns the course. */}
          <Field
            label="Refresher interval (months)"
            hint="Optional. Re-assigns this course automatically this many months after it is completed. Blank = no refresher."
          >
            <Input
              type="number"
              min={1}
              value={form.refresherIntervalMonths}
              onChange={(e) => setForm({ ...form, refresherIntervalMonths: e.target.value })}
              placeholder="e.g. 12"
            />
          </Field>
        </div>
        <div className="mt-1 space-y-2 rounded border border-slate-200 p-3">
          <div className="text-xs font-medium uppercase text-slate-500">Assessment settings</div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.randomizeQuestions} onChange={(e) => setForm({ ...form, randomizeQuestions: e.target.checked })} />
            Randomize questions
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.showExplanations} onChange={(e) => setForm({ ...form, showExplanations: e.target.checked })} />
            Show incorrect-answer explanations after a failed attempt
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.blockAfterMaxAttempts} onChange={(e) => setForm({ ...form, blockAfterMaxAttempts: e.target.checked })} />
            Block the assessment after maximum failed attempts
          </label>
        </div>
      </Dialog>
    </div>
  );
}
