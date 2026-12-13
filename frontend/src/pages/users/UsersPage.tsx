import { useState } from 'react';
import { useOnEscape } from '@/hooks/useOnEscape';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus, Upload, ClipboardList } from 'lucide-react';
import { ExportMenu } from '@/components/common/ExportMenu';
import { userType as userTypeEnum } from '@izlearn/shared';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column, type TableSort } from '@/components/common/DataTable';
import { ESignatureModal, type ESignaturePayload } from '@/components/common/ESignatureModal';
import { MultiSelect } from '@/components/common/MultiSelect';
import { SearchableSelect, type SearchOption } from '@/components/common/SearchableSelect';
import { Button } from '@/components/ui/button';
import { Input, Field, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { api, apiError } from '@/lib/axios';
import { svc, downloadBlob, filenameFromResponse } from '@/services';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { personLabel } from '@/lib/format';

interface UserRow {
  id: string;
  fullName: string;
  employeeId: string;
  windowsUsername: string;
  userType: string;
  email?: string | null;
  departmentId?: string;
  locationId?: string;
  departmentName?: string | null;
  locationName?: string | null;
  roleNames?: string[];
  supervisorId?: string | null;
  designationId?: string | null;
  designationIds?: string[];
  functionalRoleNames?: string[];
  isActive: boolean;
  /** From the server: which actions this viewer may take on THIS user (seeing a user is not enough). */
  can?: { edit: boolean; assign: boolean; approve: boolean; reset_password: boolean };
}

/** Whether `action` applies to this user — the server's per-row answer (true when it gave none). */
const rowCan = (r: UserRow | null | undefined, action: keyof NonNullable<UserRow['can']>) => r?.can ? r.can[action] : true;

const EMPTY_EDIT_FORM = {
  fullName: '',
  email: '',
  departmentId: '',
  locationId: '',
  supervisorId: '',
  designationId: '',
  designationIds: [] as string[],
  roleIds: [] as string[],
  userType: 'INTERNAL',
};

type ActionKind = 'activate' | 'deactivate' | 'resetPassword';

const ACTION_LABEL: Record<ActionKind, string> = {
  activate: 'Activate',
  deactivate: 'Deactivate',
  resetPassword: 'Reset Password',
};

const ACTION_MEANING: Record<ActionKind, string> = {
  activate: 'Performed',
  deactivate: 'Performed',
  resetPassword: 'Performed',
};

const USER_TYPE_OPTIONS = userTypeEnum.options.map((v) => ({ value: v, label: v }));

/** D1/D8: derive the auto-username preview (first.last, lowercase) shown live in the field. */
function genUsername(fullName: string): string {
  const parts = fullName.trim().toLowerCase().split(/\s+/).filter(Boolean).map((p) => p.replace(/[^a-z0-9]/g, '')).filter(Boolean);
  if (!parts.length) return '';
  return parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : parts[0];
}

const EMPTY_FORM = {
  userType: 'INTERNAL',
  fullName: '',
  employeeId: '',
  windowsUsername: '',
  email: '',
  departmentId: '',
  locationId: '',
  supervisorId: '',
  designationId: '',
  designationIds: [] as string[],
  roleIds: [] as string[],
  remarks: '',
};

type StatusFilter = 'active' | 'inactive' | 'all';

/* Lifecycle removed from the Users module (kept commented for easy restore).
interface Lifecycle {
  releaseStage: string;
  releasedAt?: string | null;
  jd: { title: string; acknowledged: boolean } | null;
  jdAcknowledged: boolean;
  cvCompleted: boolean;
  tni: { total: number; approved: number; pending: number };
  training: { total: number; completed: number; complete: boolean };
  eligibleForRelease: boolean;
}

// CR-15/16: user onboarding lifecycle — JD acknowledgement, CV, TNI, training
// completion, and the release stage (advanced by an e-signed action).
function LifecycleDialog({ user, canApprove, onClose }: { user: { id: string; fullName: string }; canApprove: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [signStage, setSignStage] = useState<'READY_FOR_RELEASE' | 'RELEASED' | 'ONBOARDING' | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['user-lifecycle', user.id], queryFn: () => svc.users.lifecycle(user.id) as unknown as Promise<Lifecycle> });

  const releaseMut = useMutation({
    mutationFn: (sig: ESignaturePayload) => {
      const { reason, ...signature } = sig;
      return svc.users.setReleaseStage(user.id, { stage: signStage, reasonForChange: (reason ?? '').trim(), signature });
    },
    onSuccess: () => {
      toast.success('Release stage updated.');
      qc.invalidateQueries({ queryKey: ['user-lifecycle', user.id] });
      setSignStage(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const Row = ({ label, ok, detail }: { label: string; ok: boolean; detail?: string }) => (
    <div className="flex items-center justify-between border-b border-slate-100 py-2 text-sm">
      <span className="text-slate-600">{label}</span>
      <span className={ok ? 'font-medium text-green-700' : 'text-amber-700'}>{detail ?? (ok ? 'Complete' : 'Pending')}</span>
    </div>
  );

  return (
    <Dialog open onClose={onClose} title={`Lifecycle — ${user.fullName}`} footer={<Button variant="outline" onClick={onClose}>Close</Button>}>
      {isLoading || !data ? (
        <p className="py-6 text-center text-sm text-slate-500">Loading…</p>
      ) : (
        <div>
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm text-slate-500">Release stage</span>
            <Badge tone={data.releaseStage === 'RELEASED' ? 'COMPLETED' : data.releaseStage === 'READY_FOR_RELEASE' ? 'APPROVED' : 'PENDING'}>
              {data.releaseStage.replace(/_/g, ' ')}
            </Badge>
          </div>
          <Row label="Job Description acknowledged" ok={data.jdAcknowledged} detail={data.jd ? undefined : 'No JD assigned'} />
          <Row label="CV completed" ok={data.cvCompleted} />
          <Row label="TNI" ok={data.tni.pending === 0} detail={`${data.tni.approved} approved · ${data.tni.pending} pending`} />
          <Row label="Training" ok={data.training.complete} detail={`${data.training.completed}/${data.training.total} complete`} />
          {canApprove && (
            <div className="mt-4 flex flex-wrap gap-2">
              {data.releaseStage !== 'READY_FOR_RELEASE' && (
                <Button size="sm" variant="outline" disabled={!data.eligibleForRelease} onClick={() => setSignStage('READY_FOR_RELEASE')} title={data.eligibleForRelease ? '' : 'JD acknowledgement and all training must be complete'}>
                  Mark ready for release
                </Button>
              )}
              {data.releaseStage !== 'RELEASED' && (
                <Button size="sm" disabled={!data.eligibleForRelease} onClick={() => setSignStage('RELEASED')}>
                  Release user
                </Button>
              )}
              {data.releaseStage !== 'ONBOARDING' && (
                <Button size="sm" variant="outline" onClick={() => setSignStage('ONBOARDING')}>
                  Back to onboarding
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      <ESignatureModal
        open={!!signStage}
        onClose={() => setSignStage(null)}
        title="Sign — change release stage"
        defaultMeaning="Approved"
        requireReason
        onConfirm={async (sig) => { await releaseMut.mutateAsync(sig); }}
      />
    </Dialog>
  );
}
*/

export default function UsersPage() {
  const qc = useQueryClient();
  const hasPermission = useAuthStore((s) => s.hasPermission);
  // Each button follows its own toggle, exactly as the API enforces it (catalog v2):
  // Edit User → general fields; Assign → reporting manager + functional roles;
  // Approve → activate / deactivate / change roles; Reset Password → reset.
  const canEdit = hasPermission('userManagement', 'edit');
  const canAssign = hasPermission('userManagement', 'assign');
  const canApprove = hasPermission('userManagement', 'approve');
  const canResetPassword = hasPermission('userManagement', 'reset_password');
  const canPrint = hasPermission('userManagement', 'print');
  const canExport = hasPermission('userManagement', 'export');
  // Each header action is gated on its OWN granular permission so a toggle in Roles &
  // Access Control affects exactly that action. These are read EXACTLY from the stored
  // matrix (no legacy read/write fallback): 'create' would otherwise be implied by the
  // derived `write` flag (set by edit/assign/etc.), making the "Request New User" toggle
  // have no effect; 'bulk_upload' has no fallback but is read the same way for clarity.
  const rawUM = (useAuthStore((s) => s.user?.permissions) as Record<string, Record<string, boolean>> | undefined)?.userManagement ?? {};
  const canBulkUpload = rawUM.bulk_upload === true;
  const canCreateRequest = rawUM.create === true;
  const canViewRequests = hasPermission('userRequests', 'view');
  // Each action reaches direct reports, or everyone with its "… All Users" toggle; the
  // server says per row which apply, so the buttons match what it will accept.
  const canOpenEdit = (r: UserRow) => (canEdit && rowCan(r, 'edit')) || (canAssign && rowCan(r, 'assign')) || (canApprove && rowCan(r, 'approve'));

  const [page, setPage] = useState(1);
  const [tableSort, setTableSort] = useState<TableSort>({ key: 'fullName', direction: 'asc' });
  const [search, setSearch] = useState('');
  // CR-12: Active / Inactive / All filter (drives the API includeInactive flag).
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [exporting, setExporting] = useState(false);
  // Item 7: live export progress percentage.
  const [exportPct, setExportPct] = useState<number | null>(null);

  const [esign, setEsign] = useState<{ open: boolean; action: ActionKind; user?: UserRow; reason: string }>({
    open: false,
    action: 'activate',
    reason: '',
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [resetPwdDialog, setResetPwdDialog] = useState<{ username: string; tempPassword: string } | null>(null);
  useOnEscape(!!resetPwdDialog, () => setResetPwdDialog(null));

  // CR-12: read-only View dialog
  const [viewUser, setViewUser] = useState<UserRow | null>(null);
  // The detail carries the Reporting Manager's name (the list row has only the id).
  const viewDetail = useQuery({ queryKey: ['user-detail', viewUser?.id], queryFn: () => svc.users.get(viewUser!.id), enabled: !!viewUser?.supervisorId });
  // Lifecycle removed from the Users module (kept commented for easy restore):
  // const [lifecycleUser, setLifecycleUser] = useState<UserRow | null>(null);

  // Phase 3: edit details (write, e-signed per CR-14) + change roles (approve, e-signed)
  const [editUser, setEditUser] = useState<UserRow | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_EDIT_FORM);
  // D4: original RBAC roles of the user being edited, to detect a role change (approve-gated).
  const [editOrigRoleIds, setEditOrigRoleIds] = useState<string[]>([]);
  // What the viewer may change on the user being edited.
  const eCanEdit = canEdit && rowCan(editUser, 'edit');
  const eCanAssign = canAssign && rowCan(editUser, 'assign');
  const eCanApprove = canApprove && rowCan(editUser, 'approve');
  const [editEsignOpen, setEditEsignOpen] = useState(false);

  // S4: department filter (dropdown). Applies for every viewer, including org-wide ones.
  const [departmentId, setDepartmentId] = useState('');
  // Structure lists (filter + create/edit form) come from the Users module's own lookup, so
  // managing users needs no Master Setup or Roles access.
  const org = useQuery({ queryKey: ['lookups', 'users-org'], queryFn: () => svc.lookups.org('users') });
  const opt = (xs: Array<{ id: string; name: string }> | undefined) => (xs ?? []).map((x) => ({ value: x.id, label: x.name }));
  const deptOpts = opt(org.data?.departments);

  const includeInactive = statusFilter !== 'active';
  const params = { page, pageSize: 50, search: search || undefined, includeInactive, isActive: statusFilter === 'all' ? undefined : statusFilter === 'active', departmentId: departmentId || undefined, sortBy: tableSort.key, sortDir: tableSort.direction };
  const { data, isLoading } = useQuery({ queryKey: ['users', params], queryFn: () => svc.users.list(params) });

  const rawRows = (data?.data ?? []) as unknown as UserRow[];
  const rows = rawRows;

  // CR-13: mandatory-field gating for the create/edit forms.
  // D8: username is auto-generated server-side (not required here). D9: email mandatory.
  const createFormValid =
    !!form.fullName && !!form.employeeId && !!form.email && !!form.departmentId && !!form.locationId && form.roleIds.length > 0;
  const editFormValid = !!editForm.fullName && !!editForm.departmentId && !!editForm.locationId;

  const deptPickOpts = opt(org.data?.departments);
  const locOpts = opt(org.data?.locations);
  const roleOpts = opt(org.data?.roles);
  const desigOpts = opt(org.data?.designations);
  // D2: Reporting Manager picker shows ACTIVE users only, from EVERY department — through its
  // own lookup (Create / Edit / Assign), not the Users list, which a viewer without View All
  // Users sees only for their direct reports (and department, with View Department Users).
  const canPickManager = ['create', 'edit', 'assign'].some((a) => hasPermission('userManagement', a));
  const managers = useQuery({ queryKey: ['lookups', 'managers'], queryFn: () => svc.lookups.managers(), enabled: canPickManager });

  // Reporting Manager options = active users, labelled name · ID · department, self excluded.
  const supervisorOptions = (excludeId?: string): SearchOption[] =>
    (managers.data ?? [])
      .filter((u) => u.id !== excludeId && u.isActive)
      .map((u) => ({ value: u.id, label: `${personLabel(u.fullName, u.employeeId)}`, sublabel: u.department ?? undefined }));

  const actionMutation = useMutation({
    mutationFn: ({ action, id, body }: { action: ActionKind; id: string; body: unknown }) => svc.users[action](id, body),
    onSuccess: (res, v) => {
      qc.invalidateQueries({ queryKey: ['users'] });
      const d = res as { windowsUsername?: string; tempPassword?: string } | undefined;
      if (v.action === 'resetPassword' && d?.tempPassword) {
        setResetPwdDialog({ username: d.windowsUsername ?? esign.user?.windowsUsername ?? '', tempPassword: d.tempPassword });
      } else {
        toast.success(`${ACTION_LABEL[v.action]} completed.`);
      }
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const createMutation = useMutation({
    mutationFn: (body: unknown) => svc.users.createRequest(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.invalidateQueries({ queryKey: ['user-requests'] });
      toast.success('User request submitted for approval.');
      setCreateOpen(false);
      setForm(EMPTY_FORM);
      setUsernameTouched(false);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const updateUserMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => svc.users.update(id, body),
    // No success toast or dialog-close here: saving a user can be TWO requests (details,
    // then RBAC roles). Reporting success after the first one announced "updated", closed
    // the dialog, and only then surfaced the role-change error — so a failed role change
    // looked like a successful save. Success is reported once both have landed, below.
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (e) => toast.error(apiError(e)),
  });

  // D4: RBAC role changes stay an approve-gated, PERMISSION_CHANGE-audited action even
  // though they are now edited from inside the Edit User dialog.
  const changeRolesMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => svc.users.changeRoles(id, body),
    onSuccess: () => {
      // Refresh the user list so updated roles show immediately.
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (e) => toast.error(apiError(e)),
  });

  function openAction(action: ActionKind, user: UserRow) {
    setEsign({ open: true, action, user, reason: '' });
  }

  async function openEditUser(row: UserRow) {
    setEditUser(row);
    setEditForm({
      fullName: row.fullName ?? '',
      email: row.email ?? '',
      departmentId: row.departmentId ?? '',
      locationId: row.locationId ?? '',
      supervisorId: row.supervisorId ?? '',
      designationId: row.designationId ?? '',
      designationIds: row.designationIds ?? (row.designationId ? [row.designationId] : []),
      roleIds: [],
      userType: row.userType ?? 'INTERNAL',
    });
    setEditOrigRoleIds([]);
    // D4: load the user's current RBAC roles so they can be edited here (approvers only).
    try {
      const full = (await svc.users.get(row.id)) as { roleIds?: string[] };
      const current = full.roleIds ?? [];
      setEditForm((f) => ({ ...f, roleIds: current }));
      setEditOrigRoleIds(current);
    } catch {
      /* leave empty if detail fetch fails */
    }
  }

  // The filters go to the server, which re-reads the users and renders the PDF. Note this
  // prints ALL matching rows, not just the page on screen, which is what a printed list of
  // "Users" is expected to contain.
  function handlePrint() {
    void printDocument('users', { search, status: statusFilter });
  }

  // CR-12: download the filtered users list from the export endpoint (authenticated blob).
  async function handleExport(format: 'xlsx' | 'csv') {
    setExporting(true);
    setExportPct(0);
    try {
      const res = await api.get('/users/export', {
        params: { format, search: search || undefined, includeInactive },
        responseType: 'blob',
        onDownloadProgress: (e: { loaded: number; total?: number }) => {
          if (e.total) setExportPct(Math.min(100, Math.round((e.loaded / e.total) * 100)));
        },
      });
      // Server's standardised name — a.download would otherwise override it.
      downloadBlob(res.data as Blob, filenameFromResponse(res, `users.${format}`));
      toast.success('Users exported.');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setExporting(false);
      setExportPct(null);
    }
  }

  async function confirmAction(signature: ESignaturePayload) {
    if (!esign.user) return;
    const reason = (signature.reason ?? '').trim();
    if (reason.length < 5) {
      throw new Error('A reason of at least 5 characters is required.');
    }
    const { reason: _r, ...sig } = signature;
    await actionMutation.mutateAsync({
      action: esign.action,
      id: esign.user.id,
      body: { reasonForChange: reason, signature: sig },
    });
  }

  const columns: Column<UserRow>[] = [
    { key: 'fullName', header: 'Full Name', sortKey: 'fullName' },
    { key: 'employeeId', header: 'Employee ID', sortKey: 'employeeId' },
    { key: 'windowsUsername', header: 'Username', sortKey: 'windowsUsername' },
    { key: 'userType', header: 'Type', sortKey: 'userType' },
    {
      key: 'roles',
      header: 'Roles',
      render: (r) => (r.roleNames && r.roleNames.length ? r.roleNames.join(', ') : '—'),
    },
    {
      key: 'status',
      header: 'Status',
      sortKey: 'isActive',
      render: (r) => <Badge tone={r.isActive ? 'APPROVED' : 'default'}>{r.isActive ? 'Active' : 'Inactive'}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => setViewUser(r)}>
            View
          </Button>
          {/* Lifecycle removed from the Users module (kept commented for easy restore):
          <Button size="sm" variant="outline" onClick={() => setLifecycleUser(r)}>
            Lifecycle
          </Button> */}
          {canOpenEdit(r) && (
            <Button size="sm" variant="outline" onClick={() => openEditUser(r)}>
              Edit
            </Button>
          )}
          {canApprove && rowCan(r, 'approve') &&
            (r.isActive ? (
              <Button size="sm" variant="outline" onClick={() => openAction('deactivate', r)}>
                Deactivate
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => openAction('activate', r)}>
                Activate
              </Button>
            ))}
          {canResetPassword && rowCan(r, 'reset_password') && (
            <Button size="sm" variant="outline" onClick={() => openAction('resetPassword', r)}>
              Reset Password
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Users"
        description="Manage user accounts, requests and bulk onboarding."
        actions={
          <>
            {canViewRequests && (
              <Link to="/users/requests">
                <Button variant="outline">
                  <ClipboardList className="h-4 w-4" /> Requests
                </Button>
              </Link>
            )}
            {canBulkUpload && (
              <Link to="/users/bulk">
                <Button variant="outline">
                  <Upload className="h-4 w-4" /> Bulk Upload
                </Button>
              </Link>
            )}
            {(canExport || canPrint) && (
              <ExportMenu
                busy={exporting}
                formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
                onSelect={(f) => {
                  if (f === 'print') return handlePrint();
                  // PDF is the same server-rendered document as Print, downloaded instead.
                  if (f === 'pdf') return void downloadDocumentPdf('users', { search, status: statusFilter });
                  return handleExport(f === 'excel' ? 'xlsx' : 'csv');
                }}
              />
            )}
            {exporting && <span className="self-center text-sm text-slate-500">Exporting… {exportPct ?? 0}%</span>}
            {canCreateRequest && (
              <Button onClick={() => setCreateOpen(true)}>
                <UserPlus className="h-4 w-4" /> New User Request
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder="Search name, ID, email, type, role…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="w-40"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as StatusFilter);
            setPage(1);
          }}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
            { value: 'all', label: 'All' },
          ]}
        />
        {/* S4: department-wise filter. */}
        <Select
          className="w-56"
          value={departmentId}
          onChange={(e) => {
            setDepartmentId(e.target.value);
            setPage(1);
          }}
          options={deptOpts}
          placeholder="All departments"
        />
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        loading={isLoading}
        page={data?.page ?? page}
        pageSize={data?.pageSize ?? 50}
        total={data?.total ?? 0}
        onPageChange={setPage}
        sort={tableSort}
        onSortChange={(next) => { setTableSort(next); setPage(1); }}
        emptyText="No users found."
      />

      <ESignatureModal
        open={esign.open}
        onClose={() => setEsign((s) => ({ ...s, open: false }))}
        onConfirm={confirmAction}
        title={`${ACTION_LABEL[esign.action]} — ${esign.user?.fullName ?? ''}`}
        defaultMeaning={ACTION_MEANING[esign.action]}
        requireReason
      />

      {/* Lifecycle dialog removed from the Users module (kept commented for easy restore):
      {lifecycleUser && (
        <LifecycleDialog user={lifecycleUser} canApprove={canApprove} onClose={() => setLifecycleUser(null)} />
      )} */}

      <Dialog
        open={!!viewUser}
        onClose={() => setViewUser(null)}
        title={`User Details — ${viewUser?.fullName ?? ''}`}
        footer={
          <Button variant="outline" onClick={() => setViewUser(null)}>
            Close
          </Button>
        }
      >
        {viewUser && (
          <dl className="grid grid-cols-3 gap-x-4 gap-y-2 text-sm">
            <dt className="font-medium text-slate-500">Full Name</dt>
            <dd className="col-span-2">{viewUser.fullName}</dd>
            <dt className="font-medium text-slate-500">Employee ID</dt>
            <dd className="col-span-2">{viewUser.employeeId}</dd>
            <dt className="font-medium text-slate-500">Username</dt>
            <dd className="col-span-2">{viewUser.windowsUsername}</dd>
            <dt className="font-medium text-slate-500">Email</dt>
            <dd className="col-span-2">{viewUser.email || '—'}</dd>
            <dt className="font-medium text-slate-500">User Type</dt>
            <dd className="col-span-2">{viewUser.userType}</dd>
            <dt className="font-medium text-slate-500">Department</dt>
            <dd className="col-span-2">{viewUser.departmentName || '—'}</dd>
            <dt className="font-medium text-slate-500">Location</dt>
            <dd className="col-span-2">{viewUser.locationName || '—'}</dd>
            <dt className="font-medium text-slate-500">Functional Role(s)</dt>
            <dd className="col-span-2">{viewUser.functionalRoleNames && viewUser.functionalRoleNames.length ? viewUser.functionalRoleNames.join(', ') : '—'}</dd>
            <dt className="font-medium text-slate-500">Reporting Manager</dt>
            <dd className="col-span-2">
              {(() => {
                const d = viewDetail.data as { supervisorName?: string | null; supervisorEmployeeId?: string | null } | undefined;
                return d?.supervisorName ? `${d.supervisorName}${d.supervisorEmployeeId ? ` (${d.supervisorEmployeeId})` : ''}` : viewUser.supervisorId ? '…' : '—';
              })()}
            </dd>
            <dt className="font-medium text-slate-500">Roles</dt>
            <dd className="col-span-2">{viewUser.roleNames && viewUser.roleNames.length ? viewUser.roleNames.join(', ') : '—'}</dd>
            <dt className="font-medium text-slate-500">Status</dt>
            <dd className="col-span-2">
              <Badge tone={viewUser.isActive ? 'APPROVED' : 'default'}>{viewUser.isActive ? 'Active' : 'Inactive'}</Badge>
            </dd>
          </dl>
        )}
      </Dialog>

      {/* CR-13/CR-14: Edit user details (userManagement:write, e-signed) */}
      <Dialog
        open={!!editUser}
        onClose={() => setEditUser(null)}
        title={`Edit User — ${editUser?.fullName ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditUser(null)}>
              Cancel
            </Button>
            <Button disabled={!editFormValid} onClick={() => setEditEsignOpen(true)}>
              Sign &amp; Save…
            </Button>
          </>
        }
      >
        {!(eCanEdit && eCanAssign) && (
          <p className="mb-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {eCanEdit
              ? 'You can edit these details. Reporting manager and functional roles need the Assign permission.'
              : eCanAssign
                ? 'You can change the reporting manager and functional roles. Other details need the Edit User permission.'
                : 'You can change roles only. Other details need the Edit User or Assign permission.'}
          </p>
        )}
        <div className={eCanEdit ? undefined : 'pointer-events-none opacity-60'} aria-disabled={!eCanEdit}>
        <Field label="Full Name" required error={!editForm.fullName ? 'Full name is required.' : undefined}>
          <Input value={editForm.fullName} onChange={(e) => setEditForm((f) => ({ ...f, fullName: e.target.value }))} />
        </Field>
        <Field label="Email">
          <Input type="email" value={editForm.email} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} />
        </Field>
        <Field label="User Type" required>
          <Select options={USER_TYPE_OPTIONS} value={editForm.userType} onChange={(e) => setEditForm((f) => ({ ...f, userType: e.target.value }))} />
        </Field>
        <Field label="Department" required error={!editForm.departmentId ? 'Department is required.' : undefined}>
          <Select
            placeholder="Select department…"
            options={deptPickOpts}
            value={editForm.departmentId}
            onChange={(e) => setEditForm((f) => ({ ...f, departmentId: e.target.value }))}
          />
        </Field>
        <Field label="Location" required error={!editForm.locationId ? 'Location is required.' : undefined}>
          <Select
            placeholder="Select location…"
            options={locOpts}
            value={editForm.locationId}
            onChange={(e) => setEditForm((f) => ({ ...f, locationId: e.target.value }))}
          />
        </Field>
        </div>
        <div className={eCanAssign ? undefined : 'pointer-events-none opacity-60'} aria-disabled={!eCanAssign}>
        <Field label="Reporting Manager">
          <SearchableSelect
            placeholder="Select reporting manager…"
            options={supervisorOptions(editUser?.id)}
            value={editForm.supervisorId}
            onChange={(supervisorId) => setEditForm((f) => ({ ...f, supervisorId }))}
            emptyText="No matching users"
          />
        </Field>
        <Field label="Functional Role(s)">
          <MultiSelect
            options={desigOpts}
            value={editForm.designationIds}
            onChange={(designationIds) => setEditForm((f) => ({ ...f, designationIds }))}
            placeholder="Search functional roles…"
          />
        </Field>
        </div>
        {/* D3/D4: RBAC roles edited here (approvers only) using the same searchable multi-select. */}
        {eCanApprove && (
          <Field label="Roles" hint="Changing roles is a controlled action and is recorded as a permission change.">
            <MultiSelect
              options={roleOpts}
              value={editForm.roleIds}
              onChange={(roleIds) => setEditForm((f) => ({ ...f, roleIds }))}
              placeholder="Search roles…"
            />
          </Field>
        )}
      </Dialog>

      {/* CR-14: editing a user requires a two-component e-signature (reason collected here too). */}
      <ESignatureModal
        open={editEsignOpen}
        onClose={() => setEditEsignOpen(false)}
        onConfirm={async (signature) => {
          if (!editUser) return;
          const reason = (signature.reason ?? '').trim();
          if (reason.length < 5) throw new Error('A reason of at least 5 characters is required.');
          const { reason: _r, ...sig } = signature;
          // A role holding only Approve edits roles alone; the details call would be refused.
          if (eCanEdit || eCanAssign) await updateUserMutation.mutateAsync({
            id: editUser.id,
            body: {
              fullName: editForm.fullName,
              email: editForm.email || undefined,
              departmentId: editForm.departmentId,
              locationId: editForm.locationId,
              supervisorId: editForm.supervisorId || undefined,
              designationIds: editForm.designationIds,
              userType: editForm.userType,
              reasonForChange: reason,
              signature: sig,
            },
          });
          // D4: if an approver changed the RBAC roles, apply that as a separate
          // approve-gated, PERMISSION_CHANGE-audited action, reusing the same signature.
          const rolesChanged =
            eCanApprove &&
            editForm.roleIds.length > 0 &&
            (editForm.roleIds.length !== editOrigRoleIds.length ||
              editForm.roleIds.some((id) => !editOrigRoleIds.includes(id)));
          if (rolesChanged) {
            // Throws on failure, which leaves the e-signature dialog open with the error
            // shown, so the save can be corrected instead of silently half-applying.
            await changeRolesMutation.mutateAsync({
              id: editUser.id,
              body: { roleIds: editForm.roleIds, reasonForChange: reason, signature: sig },
            });
          }
          toast.success(rolesChanged ? 'User details and roles updated.' : 'User details updated.');
          setEditUser(null);
        }}
        title={`Edit User — ${editUser?.fullName ?? ''}`}
        defaultMeaning="Approved"
        requireReason
      />

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New User Request"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                createMutation.mutate({
                  userType: form.userType,
                  fullName: form.fullName,
                  employeeId: form.employeeId,
                  windowsUsername: form.windowsUsername || undefined,
                  email: form.email,
                  departmentId: form.departmentId,
                  locationId: form.locationId,
                  supervisorId: form.supervisorId || undefined,
                  designationIds: form.designationIds,
                  roleIds: form.roleIds,
                  remarks: form.remarks || undefined,
                })
              }
              disabled={createMutation.isPending || !createFormValid}
            >
              {createMutation.isPending ? 'Submitting…' : 'Submit Request'}
            </Button>
          </>
        }
      >
        <Field label="User Type" required>
          <Select options={USER_TYPE_OPTIONS} value={form.userType} onChange={(e) => setForm((f) => ({ ...f, userType: e.target.value }))} />
        </Field>
        <Field label="Full Name" required error={!form.fullName ? 'Full name is required.' : undefined}>
          <Input
            value={form.fullName}
            onChange={(e) => {
              const fullName = e.target.value;
              // D1: auto-fill the username field live from the name until the user edits it.
              setForm((f) => ({ ...f, fullName, ...(usernameTouched ? {} : { windowsUsername: genUsername(fullName) }) }));
            }}
          />
        </Field>
        <Field label="Employee ID" required error={!form.employeeId ? 'Employee ID is required.' : undefined}>
          <Input value={form.employeeId} onChange={(e) => setForm((f) => ({ ...f, employeeId: e.target.value }))} />
        </Field>
        <Field label="Username (auto-generated, editable)" hint="Filled from the full name (first.last). Edit to override; a number is added automatically if it already exists.">
          <Input value={form.windowsUsername} onChange={(e) => { setUsernameTouched(true); setForm((f) => ({ ...f, windowsUsername: e.target.value })); }} />
        </Field>
        <Field label="Email" required error={!form.email ? 'Email is required (the temporary password is emailed here).' : undefined}>
          <Input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
        </Field>
        <Field label="Department" required error={!form.departmentId ? 'Department is required.' : undefined}>
          <Select
            placeholder="Select department…"
            options={deptPickOpts}
            value={form.departmentId}
            onChange={(e) => setForm((f) => ({ ...f, departmentId: e.target.value }))}
          />
        </Field>
        <Field label="Location" required error={!form.locationId ? 'Location is required.' : undefined}>
          <Select
            placeholder="Select location…"
            options={locOpts}
            value={form.locationId}
            onChange={(e) => setForm((f) => ({ ...f, locationId: e.target.value }))}
          />
        </Field>
        <Field label="Reporting Manager">
          <SearchableSelect
            placeholder="Select reporting manager…"
            options={supervisorOptions()}
            value={form.supervisorId}
            onChange={(supervisorId) => setForm((f) => ({ ...f, supervisorId }))}
            emptyText="No matching users"
          />
        </Field>
        <Field label="Functional Role(s)">
          <MultiSelect
            options={desigOpts}
            value={form.designationIds}
            onChange={(designationIds) => setForm((f) => ({ ...f, designationIds }))}
            placeholder="Search functional roles…"
          />
        </Field>
        <Field label="Roles" required error={form.roleIds.length === 0 ? 'At least one role is required.' : undefined}>
          <MultiSelect
            options={roleOpts}
            value={form.roleIds}
            onChange={(roleIds) => setForm((f) => ({ ...f, roleIds }))}
            placeholder="Search roles…"
          />
        </Field>
        <Field label="Remarks">
          <Textarea value={form.remarks} onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))} />
        </Field>
      </Dialog>

      {resetPwdDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
            <h2 className="mb-1 text-lg font-semibold">Password Reset Successfully</h2>
            <p className="mb-4 text-sm text-slate-500">
              Both the login password and the electronic-signature password have been reset to the same temporary value.
              Share these credentials with the user securely. The temporary password cannot be retrieved again.
            </p>
            <div className="mb-3 rounded border border-slate-200 bg-slate-50 p-4 font-mono text-sm">
              <div className="mb-1">
                <span className="text-slate-500">Username: </span>
                <strong>{resetPwdDialog.username}</strong>
              </div>
              <div>
                <span className="text-slate-500">Temp Password (login &amp; signature): </span>
                <strong>{resetPwdDialog.tempPassword}</strong>
              </div>
            </div>
            <p className="mb-4 text-xs text-amber-600">
              The user will be required to change their login password on their next login. They should also set a new
              electronic-signature password from their profile.
            </p>
            <button
              className="w-full rounded bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
              onClick={() => { setResetPwdDialog(null); toast.success('Reset Password completed.'); }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
