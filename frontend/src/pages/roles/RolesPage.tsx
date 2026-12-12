import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Eye, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { InfoTooltip } from '@/components/ui/InfoTooltip';
import { PERMISSION_CATALOG, PERMISSION_CATEGORIES, dependantsOf, permissionLabel, requiresOf, type PermModuleDef } from '@izlearn/shared';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/common/DataTable';
import { Button } from '@/components/ui/button';
import { Input, Field, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { ESignatureModal, type ESignaturePayload } from '@/components/common/ESignatureModal';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { ExportMenu } from '@/components/common/ExportMenu';
import { svc } from '@/services';
import { useServerSort } from '@/hooks/useServerSort';

type PermMatrix = Record<string, Record<string, boolean>>;

interface RoleRow {
  id: string;
  roleName: string;
  description?: string;
  isActive: boolean;
  /** The built-in administrator role: renameable and editable, but never deletable. */
  isSystem?: boolean;
  permissions?: PermMatrix;
  /** Built-in baseline this role started as — Restore Default falls back to its factory matrix. */
  factoryKey?: string | null;
  /** Set by "Save as Default". */
  defaultPermissions?: PermMatrix | null;
  defaultSavedAt?: string | null;
}

/**
 * Switch one toggle and keep the matrix consistent with the catalog's declared
 * dependencies: turning a toggle ON also turns on what it requires (transitively);
 * turning one OFF also turns off what depends on it. The API rejects a matrix that breaks
 * a dependency, so the editor never produces one.
 */
function setWithDependencies(matrix: PermMatrix, module: string, action: string, on: boolean): PermMatrix {
  const next: PermMatrix = Object.fromEntries(Object.entries(matrix).map(([m, f]) => [m, { ...f }]));
  const queue = [`${module}:${action}`];
  const seen = new Set<string>();
  while (queue.length) {
    const ref = queue.shift()!;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const [m, a] = ref.split(':');
    if (!next[m]) continue;
    next[m][a] = on;
    queue.push(...(on ? requiresOf(m, a) : dependantsOf(m, a)));
  }
  return next;
}


/** A blank matrix containing exactly the catalog's modules + actions, all false. */
function buildEmptyMatrix(): PermMatrix {
  const m: PermMatrix = {};
  for (const def of PERMISSION_CATALOG) {
    m[def.module] = {};
    for (const a of def.actions) m[def.module][a.key] = false;
  }
  return m;
}

/** Project a stored role's permissions onto the catalog (only real actions kept). */
function matrixFromRole(perms?: PermMatrix): PermMatrix {
  const m = buildEmptyMatrix();
  if (!perms) return m;
  for (const def of PERMISSION_CATALOG) {
    const stored = (perms[def.module] ?? {}) as Record<string, boolean>;
    for (const a of def.actions) m[def.module][a.key] = stored[a.key] === true;
  }
  return m;
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function grantedCount(matrix: PermMatrix, def: PermModuleDef): number {
  return def.actions.filter((a) => matrix[def.module]?.[a.key]).length;
}

/** A small on/off switch (accessible, dependency-free). */
function Toggle({ on, disabled, onClick }: { on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={onClick}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-primary' : 'bg-slate-300'}`}
    >
      <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  );
}

/**
 * Catalog-driven permission editor: modules grouped by category as cards, each
 * showing ONLY its real actions as toggle tiles. Search, expand/collapse, per-module
 * and global select/clear, and a read-only mode.
 */
function PermissionEditor({
  value,
  onChange,
  readOnly = false,
}: {
  value: PermMatrix;
  onChange?: (m: PermMatrix) => void;
  readOnly?: boolean;
}) {
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const set = (next: PermMatrix) => !readOnly && onChange?.(next);
  const toggleAction = (mod: string, key: string) => set(setWithDependencies(value, mod, key, !value[mod]?.[key]));
  const setModule = (def: PermModuleDef, on: boolean) => {
    let next = value;
    for (const a of def.actions) next = setWithDependencies(next, def.module, a.key, on);
    set(next);
  };
  const setAll = (on: boolean) => {
    const next: PermMatrix = {};
    for (const def of PERMISSION_CATALOG) {
      next[def.module] = {};
      for (const a of def.actions) next[def.module][a.key] = on;
    }
    set(next);
  };

  const term = q.trim().toLowerCase();
  const matches = (def: PermModuleDef) =>
    !term ||
    def.label.toLowerCase().includes(term) ||
    def.module.toLowerCase().includes(term) ||
    def.actions.some((a) => a.label.toLowerCase().includes(term) || a.key.toLowerCase().includes(term));

  const byCategory = useMemo(() => {
    const map = new Map<string, PermModuleDef[]>();
    for (const def of PERMISSION_CATALOG) {
      if (!matches(def)) continue;
      const list = map.get(def.category) ?? [];
      list.push(def);
      map.set(def.category, list);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-md border border-slate-300 px-2 py-1.5">
          <Search className="h-4 w-4 text-slate-400" />
          <input className="w-full bg-transparent text-sm outline-none" placeholder="Filter modules / actions…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {!readOnly && (
          <>
            <Button size="sm" variant="outline" onClick={() => setAll(true)}>Select All</Button>
            <Button size="sm" variant="outline" onClick={() => setAll(false)}>Clear All</Button>
          </>
        )}
      </div>

      <div className="max-h-[55vh] space-y-5 overflow-y-auto pr-1">
        {PERMISSION_CATEGORIES.filter((c) => byCategory.has(c.key)).map((cat) => {
          const mods = byCategory.get(cat.key)!;
          const isCollapsed = collapsed.has(cat.key);
          return (
            <div key={cat.key}>
              <button
                type="button"
                className="mb-2 flex w-full items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500"
                onClick={() => setCollapsed((s) => { const n = new Set(s); n.has(cat.key) ? n.delete(cat.key) : n.add(cat.key); return n; })}
              >
                {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                {cat.label}
              </button>
              {!isCollapsed && (
                <div className="grid gap-3 md:grid-cols-2">
                  {mods.map((def) => {
                    const count = grantedCount(value, def);
                    const total = def.actions.length;
                    const allOn = count === total;
                    return (
                      <div key={def.module} className="rounded-lg border border-slate-200 bg-white">
                        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              disabled={readOnly}
                              checked={allOn}
                              ref={(el) => { if (el) el.indeterminate = count > 0 && !allOn; }}
                              onChange={(e) => setModule(def, e.target.checked)}
                            />
                            <span>
                              <span className="block text-sm font-semibold text-slate-800">{def.label}</span>
                              <span className="block font-mono text-[10px] text-slate-400">{def.module}</span>
                            </span>
                          </label>
                          <div className="flex items-center gap-2">
                            <Badge tone={count > 0 ? 'APPROVED' : 'default'}>{count}/{total} granted</Badge>
                            {!readOnly && (
                              <>
                                <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setModule(def, true)}>Select all</button>
                                <button type="button" className="text-xs text-slate-400 hover:text-slate-700" onClick={() => setModule(def, false)}>Clear</button>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="grid gap-2 p-3 sm:grid-cols-2">
                          {def.actions.map((a) => {
                            const on = !!value[def.module]?.[a.key];
                            return (
                              <div
                                key={a.key}
                                className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 ${on ? 'border-primary/30 bg-primary/5' : 'border-slate-200 bg-slate-50/50'}`}
                              >
                                <span className="min-w-0">
                                  <span className="flex items-center gap-1 text-sm text-slate-700">
                                    <span className="truncate">{a.label}</span>
                                    {/* ⓘ — reveals what this permission grants on hover AND click. */}
                                    <InfoTooltip text={a.description} className="shrink-0" />
                                  </span>
                                  <span className="block font-mono text-[10px] text-slate-400">{a.key}</span>
                                  {requiresOf(def.module, a.key).length > 0 && (
                                    <span className="block text-[11px] text-slate-500">
                                      Requires: {requiresOf(def.module, a.key).map(permissionLabel).join(', ')}
                                    </span>
                                  )}
                                </span>
                                <Toggle on={on} disabled={readOnly} onClick={() => toggleAction(def.module, a.key)} />
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

type StatusFilter = 'active' | 'inactive' | 'all';

export default function RolesPage() {
  const qc = useQueryClient();
  const hasPermission = useAuthStore((s) => s.hasPermission);
  // Each action follows its own toggle (catalog v2): New Role → Create, Edit / Save as
  // Default / Restore Default → Edit, Set Active / Inactive → Archive.
  const canCreate = hasPermission('roleManagement', 'create');
  const canEdit = hasPermission('roleManagement', 'edit');
  const canArchive = hasPermission('roleManagement', 'archive');
  const canPrint = hasPermission('roleManagement', 'print');
  const canExport = hasPermission('roleManagement', 'export');

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ roleName: '', description: '', permissions: buildEmptyMatrix() });

  const [editRole, setEditRole] = useState<RoleRow | null>(null);
  const [editMatrix, setEditMatrix] = useState<PermMatrix>(buildEmptyMatrix());
  // E1: role identity (name/description) is editable from the same Edit dialog.
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [reason, setReason] = useState('');

  const [viewRole, setViewRole] = useState<RoleRow | null>(null);
  const [toggleTarget, setToggleTarget] = useState<RoleRow | null>(null);
  const [toggleReason, setToggleReason] = useState('');

  type SignState =
    | { kind: 'create' }
    | { kind: 'edit'; id: string; reason: string }
    | { kind: 'toggle'; id: string; isActive: boolean; reason: string }
    | { kind: 'saveDefault' | 'restoreDefault'; id: string; reason: string };
  const [signState, setSignState] = useState<SignState | null>(null);

  const tableSort = useServerSort(setPage);
  const params = { page, pageSize: 50, search: search || undefined, includeInactive: statusFilter !== 'active', ...tableSort.sortParams };
  const { data, isLoading } = useQuery({ queryKey: ['roles', params], queryFn: () => svc.roles.list(params) });

  const createMutation = useMutation({
    mutationFn: (body: unknown) => svc.roles.create(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['roles'] });
      toast.success('Role created.');
      setCreateOpen(false);
      setCreateForm({ roleName: '', description: '', permissions: buildEmptyMatrix() });
    },
    onError: (e) => toast.error(apiError(e)),
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => svc.roles.update(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['roles'] });
      toast.success('Role updated.');
      setEditRole(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });
  const toggleMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => svc.roles.update(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['roles'] });
      toast.success('Role status updated.');
      setToggleReason('');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  async function onSign(sig: ESignaturePayload) {
    const { reason: sigReason, ...signature } = sig;
    if (!signState) return;
    if (signState.kind === 'create') {
      await createMutation.mutateAsync({
        roleName: createForm.roleName,
        description: createForm.description || undefined,
        permissions: createForm.permissions,
        reasonForChange: (sigReason ?? '').trim(),
        signature,
      });
    } else if (signState.kind === 'edit') {
      await updateMutation.mutateAsync({
        id: signState.id,
        body: { roleName: editName.trim(), description: editDesc.trim() || undefined, permissions: editMatrix, reasonForChange: signState.reason, signature },
      });
    } else if (signState.kind === 'saveDefault' || signState.kind === 'restoreDefault') {
      const body = { reasonForChange: signState.reason, signature };
      try {
        if (signState.kind === 'saveDefault') {
          await svc.roles.saveDefault(signState.id, body);
          toast.success('Current permissions saved as this role’s default.');
        } else {
          const r = (await svc.roles.restoreDefault(signState.id, body)) as { restoredFrom?: string; unchanged?: boolean };
          toast.success(r.unchanged ? 'Permissions already match the default.' : `Permissions restored to the ${r.restoredFrom === 'saved' ? 'saved' : 'factory'} default.`);
        }
      } catch (e) {
        toast.error(apiError(e));
        throw e;
      }
      qc.invalidateQueries({ queryKey: ['roles'] });
      setEditRole(null);
    } else if (signState.kind === 'toggle') {
      await toggleMutation.mutateAsync({ id: signState.id, body: { isActive: signState.isActive, reasonForChange: signState.reason, signature } });
    }
    setSignState(null);
  }

  function openEdit(role: RoleRow) {
    setEditRole(role);
    setEditMatrix(matrixFromRole(role.permissions));
    setEditName(role.roleName);
    setEditDesc(role.description ?? '');
    setReason('');
  }

  const allRows = (data?.data ?? []) as unknown as RoleRow[];
  const rows = statusFilter === 'inactive' ? allRows.filter((r) => !r.isActive) : allRows;
  const editChanged =
    !!editRole &&
    (stableStringify(editMatrix) !== stableStringify(matrixFromRole(editRole.permissions)) ||
      editName.trim() !== editRole.roleName ||
      (editDesc.trim() || '') !== (editRole.description ?? ''));

  // Shows ALL permissions (granted + not granted), consistent with Export to Excel: a
  // matrix listing only what is granted cannot be reviewed, because absent and denied look
  // identical. "Printed by" is gone from the body - the footer carries it.
  function printMatrix(role: RoleRow) {
    void printDocument('role-permissions', { id: role.id });
  }
  // Built server-side from PERMISSION_CATALOG so the exported matrix cannot drift from
  // the printed one (they were two separate implementations of the same table).
  function exportMatrix(role: RoleRow, format: 'csv' | 'xlsx') {
    void svc.rolesExport.matrix(role.id, format).catch((e) => toast.error(apiError(e)));
  }
  function handlePrintList() {
    void printDocument('roles', { search, status: statusFilter });
  }

  const columns: Column<RoleRow>[] = [
    {
      key: 'roleName',
      header: 'Role',
      sortKey: 'roleName',
      render: (r) => (
        <span className="flex items-center gap-2">
          {r.roleName}
          {r.isSystem && (
            <Badge tone="PENDING" title="Built-in administrator role — cannot be deleted">
              Built-in
            </Badge>
          )}
        </span>
      ),
    },
    { key: 'description', header: 'Description', sortKey: 'description' },
    { key: 'status', header: 'Status', sortKey: 'isActive', render: (r) => <Badge tone={r.isActive ? 'APPROVED' : 'default'}>{r.isActive ? 'Active' : 'Inactive'}</Badge> },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setViewRole(r)}>
            <Eye className="h-4 w-4" /> View
          </Button>
          {(canEdit || canArchive) && (
            <>
              {canEdit && <Button size="sm" variant="outline" onClick={() => openEdit(r)}>Edit</Button>}
              {/* The built-in administrator role cannot be deactivated (the server refuses
                  it): don't offer an action that is guaranteed to fail. */}
              {canArchive && !r.isSystem && (
                <Button size="sm" variant={r.isActive ? 'outline' : 'primary'} onClick={() => { setToggleTarget(r); setToggleReason(''); }}>
                  {r.isActive ? 'Set Inactive' : 'Set Active'}
                </Button>
              )}
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Roles & Access Control"
        description="Define identity, scope, and per-module permissions. All changes are e-signed and audited."
        actions={
          <div className="flex gap-2">
            {(canExport || canPrint) && (
              <ExportMenu
                formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
                onSelect={(f) => {
                  const params = { search: search || undefined, status: statusFilter };
                  if (f === 'print') return handlePrintList();
                  if (f === 'pdf') return void downloadDocumentPdf('roles', params);
                  return void svc.rolesExport
                    .list({ ...params, format: f === 'excel' ? 'xlsx' : 'csv' })
                    .catch((e) => toast.error(apiError(e)));
                }}
              />
            )}
            {canCreate && <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> New Role</Button>}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" placeholder="Search by name or description…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <Select
          className="max-w-[10rem]"
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value as StatusFilter); setPage(1); }}
          options={[
            { value: 'active', label: 'Active only' },
            { value: 'inactive', label: 'Inactive only' },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        loading={isLoading}
        page={data?.page ?? page}
        pageSize={data?.pageSize ?? 50}
        total={statusFilter === 'inactive' ? rows.length : data?.total ?? 0}
        onPageChange={setPage}
        sort={tableSort.sort}
        onSortChange={tableSort.onSortChange}
        emptyText="No roles found."
      />

      {/* Create role */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New Role"
        className="max-w-5xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>Cancel</Button>
            <Button disabled={createMutation.isPending || !createForm.roleName} onClick={() => setSignState({ kind: 'create' })}>
              {createMutation.isPending ? 'Creating…' : 'Create & Sign'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Role Name" required>
            <Input value={createForm.roleName} onChange={(e) => setCreateForm((f) => ({ ...f, roleName: e.target.value }))} />
          </Field>
          <Field label="Description">
            <Input value={createForm.description} onChange={(e) => setCreateForm((f) => ({ ...f, description: e.target.value }))} />
          </Field>
        </div>
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Module &amp; Action Permissions</div>
        <PermissionEditor value={createForm.permissions} onChange={(permissions) => setCreateForm((f) => ({ ...f, permissions }))} />
      </Dialog>

      {/* Edit role */}
      <Dialog
        open={!!editRole}
        onClose={() => setEditRole(null)}
        title={`Edit role: ${editRole?.roleName ?? ''}`}
        className="max-w-5xl"
        footer={
          <>
            {/* Save as Default records the role's SAVED permissions (not unsaved edits);
                Restore Default returns to that, or to the factory default for a built-in
                role. Both use the reason below and an e-signature. */}
            <div className="mr-auto flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!editRole || editChanged || reason.trim().length < 5}
                title={editChanged ? 'Save or cancel your changes first — the default is the role’s saved permissions.' : reason.trim().length < 5 ? 'Enter a reason for change first.' : undefined}
                onClick={() => editRole && setSignState({ kind: 'saveDefault', id: editRole.id, reason: reason.trim() })}
              >
                Save as Default
              </Button>
              <Button
                variant="outline"
                disabled={!editRole || !(editRole.defaultPermissions || editRole.factoryKey) || reason.trim().length < 5}
                title={
                  editRole && !(editRole.defaultPermissions || editRole.factoryKey)
                    ? 'No default has been saved for this role yet.'
                    : reason.trim().length < 5 ? 'Enter a reason for change first.' : undefined
                }
                onClick={() => editRole && setSignState({ kind: 'restoreDefault', id: editRole.id, reason: reason.trim() })}
              >
                Restore Default
              </Button>
            </div>
            <Button variant="outline" onClick={() => setEditRole(null)} disabled={updateMutation.isPending}>Cancel</Button>
            <Button
              disabled={updateMutation.isPending || reason.trim().length < 5 || !editChanged || !editName.trim()}
              onClick={() => editRole && setSignState({ kind: 'edit', id: editRole.id, reason: reason.trim() })}
            >
              {updateMutation.isPending ? 'Saving…' : !editChanged ? 'No changes' : 'Save & Sign'}
            </Button>
          </>
        }
      >
        <div className="mb-3 grid gap-3 md:grid-cols-2">
          <Field label="Role Name" required>
            <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
          </Field>
          <Field label="Description">
            <Input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
          </Field>
        </div>
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Module &amp; Action Permissions</div>
        <PermissionEditor value={editMatrix} onChange={setEditMatrix} />
        <Field label="Reason for change" required>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Describe why this role is being changed…" />
        </Field>
      </Dialog>

      {/* View role (read-only) */}
      <Dialog
        open={!!viewRole}
        onClose={() => setViewRole(null)}
        title={`Permissions — ${viewRole?.roleName ?? ''}`}
        className="max-w-5xl"
        footer={
          <div className="flex gap-2">
            {viewRole && (canExport || canPrint) && (
              <ExportMenu
                align="left"
                formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
                onSelect={(f) => {
                  if (f === 'print') return printMatrix(viewRole);
                  if (f === 'pdf') return void downloadDocumentPdf('role-permissions', { id: viewRole.id });
                  return exportMatrix(viewRole, f === 'excel' ? 'xlsx' : 'csv');
                }}
              />
            )}
            <Button variant="outline" onClick={() => setViewRole(null)}>Close</Button>
          </div>
        }
      >
        {viewRole?.description && <p className="mb-3 text-sm text-slate-600">{viewRole.description}</p>}
        <PermissionEditor value={matrixFromRole(viewRole?.permissions)} readOnly />
      </Dialog>

      {/* Activate / deactivate role */}
      <ConfirmDialog
        open={!!toggleTarget}
        onClose={() => setToggleTarget(null)}
        title={toggleTarget?.isActive ? 'Set role inactive?' : 'Set role active?'}
        confirmLabel={toggleTarget?.isActive ? 'Set Inactive' : 'Set Active'}
        disabled={toggleReason.trim().length < 5}
        onConfirm={async () => {
          if (toggleTarget) {
            setSignState({ kind: 'toggle', id: toggleTarget.id, isActive: !toggleTarget.isActive, reason: toggleReason.trim() });
            setToggleTarget(null);
          }
        }}
      >
        <p className="text-sm text-slate-600">
          {toggleTarget?.isActive
            ? 'Making this role inactive removes its permissions from everyone holding only this role. Users left with no active role will be blocked from logging in.'
            : 'Reactivating this role restores its permissions to its holders.'}
        </p>
        <Field label="Reason for change" required>
          <Textarea value={toggleReason} onChange={(e) => setToggleReason(e.target.value)} placeholder="Reason for the status change…" />
        </Field>
      </ConfirmDialog>

      {/* Electronic signature for role create / permission edit / status change */}
      <ESignatureModal
        open={!!signState}
        onClose={() => setSignState(null)}
        title="Sign to apply role change"
        defaultMeaning="Approved"
        requireReason={signState?.kind === 'create'}
        onConfirm={onSign}
      />
    </div>
  );
}
