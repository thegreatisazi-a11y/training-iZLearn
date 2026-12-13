import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Copy, Star, FileText, Trash2, Upload } from 'lucide-react';
import {
  certificateType as certTypeEnum,
  renderCertificateTemplateHtml,
  SAMPLE_CERT_DATA,
  CERT_PLACEHOLDERS,
  FONT_FAMILIES,
  SIGNATURE_IMAGE_MAX_BYTES,
  MAX_SIGNATORIES,
  templateSignatories,
  type Signatory,
  type CertificateTemplateInput,
} from '@izlearn/shared';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/common/DataTable';
import { Button } from '@/components/ui/button';
import { Input, Field, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { svc } from '@/services';

interface TemplateRow {
  id: string;
  templateName: string;
  certificateType: string;
  isActive: boolean;
  isDefault?: boolean;
  orientation: string;
  pageSize: string;
}

const CERT_TYPES = certTypeEnum.options.map((v) => ({ value: v, label: v }));
const FONT_OPTIONS = FONT_FAMILIES.map((f) => ({ value: f, label: f }));
const ORIENTATION_OPTIONS = [
  { value: 'LANDSCAPE', label: 'Landscape' },
  { value: 'PORTRAIT', label: 'Portrait' },
];
const PAGE_SIZE_OPTIONS = [
  { value: 'A4', label: 'A4' },
  { value: 'LETTER', label: 'Letter' },
];

const EMPTY_FORM: CertificateTemplateInput = {
  templateName: '',
  certificateType: 'TRAINING',
  isActive: true,
  orientation: 'LANDSCAPE',
  pageSize: 'A4',
  primaryColor: '#0f766e',
  secondaryColor: '#334155',
  fontFamily: 'Georgia',
  orgName: '',
  headerText: 'Certificate of Training Completion',
  subHeaderText: 'This is to certify that',
  bodyText: '',
  footerText: 'Certificate No: {{certificateNumber}}',
  orgFontSize: 15,
  headerFontSize: 30,
  subHeaderFontSize: 16,
  nameFontSize: 30,
  bodyFontSize: 18,
  footerFontSize: 12,
  signatoryFontSize: 13,
  // A new template starts with no signatories; "Add signatory" adds them. The two fixed
  // signatory columns are sent blank so the list is the only source once saved.
  signatories: [],
  signatory1Name: '',
  signatory1Title: '',
  signatory1SignatureImagePath: '',
  signatory2Name: '',
  signatory2Title: '',
  signatory2SignatureImagePath: '',
  showBorder: true,
  borderColor: '#0f766e',
  borderWidth: 6,
  watermarkText: '',
  showWatermark: true,
};

function LivePreview({ form }: { form: Partial<CertificateTemplateInput> }) {
  // The organisation name an issued certificate would carry (System Configuration), not a
  // made-up sample, so the name and the blank-watermark fallback preview truthfully.
  const orgName = useAuthStore((s) => s.settings.orgName);
  const html = renderCertificateTemplateHtml(form, { ...SAMPLE_CERT_DATA, orgName: orgName || SAMPLE_CERT_DATA.orgName });
  // Render at the true page dimensions (A4 at ~96dpi) and scale to fit, so the preview
  // matches the downloaded PDF's proportions/layout — not an arbitrary iframe box.
  const portrait = form.orientation === 'PORTRAIT';
  const pageW = portrait ? 794 : 1123;
  const pageH = portrait ? 1123 : 794;
  const displayW = portrait ? 460 : 640; // width shown in the form column
  const scale = displayW / pageW;
  return (
    <div
      className="overflow-hidden rounded border border-slate-200 bg-white"
      style={{ width: displayW, height: Math.round(pageH * scale) }}
    >
      <iframe
        srcDoc={html}
        title="Certificate preview"
        style={{ width: pageW, height: pageH, border: 0, transform: `scale(${scale})`, transformOrigin: 'top left' }}
      />
    </div>
  );
}

/**
 * A signatory's signature image (PNG or JPEG, at most 500 KB), kept in the template and
 * printed above the signatory's name. A transparent PNG looks best.
 */
function SignatureImageInput({ label, value, onChange }: { label: string; value?: string | null; onChange: (v: string) => void }) {
  function pick(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) return toast.error('Choose a PNG or JPEG image.');
    if (file.size > SIGNATURE_IMAGE_MAX_BYTES) return toast.error('The signature image must be at most 500 KB.');
    const reader = new FileReader();
    reader.onload = () => onChange(String(reader.result));
    reader.readAsDataURL(file);
  }
  return (
    <Field label={label}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-14 w-40 items-center justify-center rounded-md border border-dashed border-slate-300 bg-white px-2">
          {value ? <img src={value} alt={label} className="max-h-12 max-w-full" /> : <span className="text-xs text-slate-400">No signature</span>}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">
          <Upload className="h-4 w-4" /> {value ? 'Replace' : 'Upload'}
          {/* display:none, not sr-only: see LogoField in SystemConfigPage. */}
          <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {value && <Button size="sm" variant="outline" type="button" onClick={() => onChange('')}>Remove</Button>}
      </div>
      <p className="mt-1 text-xs text-slate-500">PNG or JPEG, up to 500 KB. A transparent PNG prints best.</p>
    </Field>
  );
}

function PlaceholderBar({ onInsert }: { onInsert: (token: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1 rounded bg-slate-50 p-2 text-xs">
      {CERT_PLACEHOLDERS.map((p) => (
        <button
          key={p.token}
          type="button"
          onClick={() => onInsert(p.token)}
          className="rounded bg-white px-2 py-1 border border-slate-200 hover:bg-teal-50 hover:border-teal-400 text-slate-600"
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

/** Small inline "Size __ px" control shown next to each certificate field's label. */
function SizeInput({ value, onChange, min, max }: { value?: number | null; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <label className="flex shrink-0 items-center gap-1 text-xs font-normal text-slate-500">
      Size
      <input
        type="number"
        min={min}
        max={max}
        value={value ?? ''}
        onChange={(e) => onChange(Number(e.target.value))}
        className="iz-input h-7 w-16 px-1.5 py-0 text-xs"
      />
      px
    </label>
  );
}

/** A labelled block whose header row carries an inline per-field text-size control. */
function FieldWithSize({
  label,
  size,
  onSize,
  min,
  max,
  children,
}: {
  label: string;
  size?: number | null;
  onSize: (v: number) => void;
  min: number;
  max: number;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="iz-label">{label}</span>
        <SizeInput value={size} onChange={onSize} min={min} max={max} />
      </div>
      {children}
    </div>
  );
}

function TemplateForm({
  form,
  onChange,
}: {
  form: CertificateTemplateInput;
  onChange: (f: CertificateTemplateInput) => void;
}) {
  function set<K extends keyof CertificateTemplateInput>(key: K, val: CertificateTemplateInput[K]) {
    onChange({ ...form, [key]: val });
  }

  const signatories: Signatory[] = form.signatories ?? [];
  const setSignatories = (list: Signatory[]) => set('signatories', list);
  const updateSignatory = (i: number, patch: Partial<Signatory>) =>
    setSignatories(signatories.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  function insertInto(field: keyof CertificateTemplateInput, token: string) {
    const cur = (form[field] as string) ?? '';
    set(field, (cur + token) as CertificateTemplateInput[typeof field]);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Template Name" required>
          <Input value={form.templateName} onChange={(e) => set('templateName', e.target.value)} />
        </Field>
        <Field label="Certificate Type">
          <Select
            options={CERT_TYPES}
            value={form.certificateType}
            onChange={(e) => set('certificateType', e.target.value as CertificateTemplateInput['certificateType'])}
          />
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Field label="Orientation">
          <Select
            options={ORIENTATION_OPTIONS}
            value={form.orientation}
            onChange={(e) => set('orientation', e.target.value as CertificateTemplateInput['orientation'])}
          />
        </Field>
        <Field label="Page Size">
          <Select
            options={PAGE_SIZE_OPTIONS}
            value={form.pageSize}
            onChange={(e) => set('pageSize', e.target.value as CertificateTemplateInput['pageSize'])}
          />
        </Field>
        <Field label="Font Family">
          <Select
            options={FONT_OPTIONS}
            value={form.fontFamily}
            onChange={(e) => set('fontFamily', e.target.value as CertificateTemplateInput['fontFamily'])}
          />
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Field label="Primary Color">
          <div className="flex gap-2 items-center">
            <input type="color" value={form.primaryColor} onChange={(e) => set('primaryColor', e.target.value)} className="h-9 w-12 rounded border border-slate-200 p-1" />
            <Input value={form.primaryColor} onChange={(e) => set('primaryColor', e.target.value)} className="font-mono" />
          </div>
        </Field>
        <Field label="Secondary Color">
          <div className="flex gap-2 items-center">
            <input type="color" value={form.secondaryColor} onChange={(e) => set('secondaryColor', e.target.value)} className="h-9 w-12 rounded border border-slate-200 p-1" />
            <Input value={form.secondaryColor} onChange={(e) => set('secondaryColor', e.target.value)} className="font-mono" />
          </div>
        </Field>
        <Field label="Border Color">
          <div className="flex gap-2 items-center">
            <input type="color" value={form.borderColor} onChange={(e) => set('borderColor', e.target.value)} className="h-9 w-12 rounded border border-slate-200 p-1" />
            <Input value={form.borderColor} onChange={(e) => set('borderColor', e.target.value)} className="font-mono" />
          </div>
        </Field>
      </div>

      <p className="text-xs text-slate-500">
        Each field below has its own text size (the box on the right). Leave a field blank to remove it — the
        certificate re-centres the remaining fields automatically.
      </p>

      <FieldWithSize label="Organisation Name" size={form.orgFontSize} onSize={(v) => set('orgFontSize', v)} min={6} max={96}>
        <Input
          className="mt-1"
          placeholder="Leave blank to use the organisation name from System Config"
          value={form.orgName ?? ''}
          onChange={(e) => set('orgName', e.target.value)}
        />
      </FieldWithSize>

      <FieldWithSize label="Header Text" size={form.headerFontSize} onSize={(v) => set('headerFontSize', v)} min={8} max={120}>
        <PlaceholderBar onInsert={(t) => insertInto('headerText', t)} />
        <Input className="mt-1" value={form.headerText} onChange={(e) => set('headerText', e.target.value)} />
      </FieldWithSize>

      <FieldWithSize label="Sub-header Text" size={form.subHeaderFontSize} onSize={(v) => set('subHeaderFontSize', v)} min={6} max={96}>
        <PlaceholderBar onInsert={(t) => insertInto('subHeaderText', t)} />
        <Input className="mt-1" value={form.subHeaderText} onChange={(e) => set('subHeaderText', e.target.value)} />
      </FieldWithSize>

      <FieldWithSize label="Recipient Name (auto-filled)" size={form.nameFontSize} onSize={(v) => set('nameFontSize', v)} min={8} max={120}>
        <Input className="mt-1 bg-slate-50 text-slate-400" disabled value={SAMPLE_CERT_DATA.employeeName} />
      </FieldWithSize>

      <FieldWithSize label="Body Text" size={form.bodyFontSize} onSize={(v) => set('bodyFontSize', v)} min={6} max={96}>
        <PlaceholderBar onInsert={(t) => insertInto('bodyText', t)} />
        <Textarea className="mt-1" rows={3} value={form.bodyText} onChange={(e) => set('bodyText', e.target.value)} />
      </FieldWithSize>

      <FieldWithSize label="Footer Text" size={form.footerFontSize} onSize={(v) => set('footerFontSize', v)} min={6} max={72}>
        <PlaceholderBar onInsert={(t) => insertInto('footerText', t)} />
        <Input className="mt-1" value={form.footerText} onChange={(e) => set('footerText', e.target.value)} />
      </FieldWithSize>

      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="iz-label">Signatories</span>
          <SizeInput value={form.signatoryFontSize} onChange={(v) => set('signatoryFontSize', v)} min={6} max={72} />
        </div>
        {signatories.length === 0 && (
          <p className="rounded-md border border-dashed border-slate-300 px-3 py-2 text-sm text-slate-500">
            No signatories. The certificate prints without a signature line.
          </p>
        )}
        <div className="space-y-3">
          {signatories.map((s, i) => (
            <div key={i} className="rounded-md border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700">Signatory {i + 1}</span>
                <Button size="sm" variant="outline" type="button" className="text-red-600 hover:text-red-700"
                  title={`Remove signatory ${i + 1}`} onClick={() => setSignatories(signatories.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" /> Remove
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Name">
                  <Input aria-label={`Signatory ${i + 1} name`} value={s.name ?? ''} onChange={(e) => updateSignatory(i, { name: e.target.value })} />
                </Field>
                <Field label="Title">
                  <Input aria-label={`Signatory ${i + 1} title`} value={s.title ?? ''} onChange={(e) => updateSignatory(i, { title: e.target.value })} />
                </Field>
                <div className="col-span-2">
                  <SignatureImageInput label="Signature" value={s.signatureImagePath} onChange={(v) => updateSignatory(i, { signatureImagePath: v })} />
                </div>
              </div>
            </div>
          ))}
        </div>
        <Button size="sm" variant="outline" type="button" className="mt-3" disabled={signatories.length >= MAX_SIGNATORIES}
          title={signatories.length >= MAX_SIGNATORIES ? `At most ${MAX_SIGNATORIES} signatories fit on a certificate.` : undefined}
          onClick={() => setSignatories([...signatories, { name: '', title: '', signatureImagePath: '' }])}>
          <Plus className="h-4 w-4" /> Add signatory
        </Button>
        {signatories.length >= MAX_SIGNATORIES && <p className="mt-1 text-xs text-slate-500">At most {MAX_SIGNATORIES} signatories fit on a certificate.</p>}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <Field label="Watermark Text (optional)">
          <Input placeholder="Leave blank to use the organisation name" value={form.watermarkText ?? ''} onChange={(e) => set('watermarkText', e.target.value)} />
        </Field>
        <Field label="Border Width (px)">
          <Input type="number" min={0} max={40} value={form.borderWidth ?? 6} onChange={(e) => set('borderWidth', Number(e.target.value))} />
        </Field>
      </div>

      <div className="flex flex-wrap gap-4 text-sm text-slate-600">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.showBorder} onChange={(e) => set('showBorder', e.target.checked)} />
          Show Border
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.showWatermark} onChange={(e) => set('showWatermark', e.target.checked)} />
          Show Watermark
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
          Active
        </label>
      </div>

      <Field label="Live Preview">
        <LivePreview form={form} />
      </Field>
    </div>
  );
}

export default function CertificateTemplatesPage() {
  const qc = useQueryClient();
  // Certificate Templates is its own permission module now (split from Certificates).
  const canWrite = useAuthStore((s) => s.hasPermission)('certificateTemplates', 'edit');

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CertificateTemplateInput>({ ...EMPTY_FORM });

  const [editTemplate, setEditTemplate] = useState<TemplateRow | null>(null);
  const [editForm, setEditForm] = useState<CertificateTemplateInput>({ ...EMPTY_FORM });

  const [deleteTarget, setDeleteTarget] = useState<TemplateRow | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['certificateTemplates'],
    queryFn: () => svc.certificateTemplates.list({ includeInactive: true }),
  });

  const createMutation = useMutation({
    mutationFn: (body: CertificateTemplateInput) => svc.certificateTemplates.create(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificateTemplates'] });
      toast.success('Template created.');
      setCreateOpen(false);
      setCreateForm({ ...EMPTY_FORM });
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: CertificateTemplateInput }) =>
      svc.certificateTemplates.update(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificateTemplates'] });
      toast.success('Template updated.');
      setEditTemplate(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => svc.certificateTemplates.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificateTemplates'] });
      toast.success('Template deleted.');
      setDeleteTarget(null);
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => svc.certificateTemplates.duplicate(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificateTemplates'] });
      toast.success('Template duplicated.');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const setDefaultMutation = useMutation({
    mutationFn: (id: string) => svc.certificateTemplates.setDefault(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificateTemplates'] });
      toast.success('Default template updated.');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  async function openEdit(row: TemplateRow) {
    try {
      const full = await svc.certificateTemplates.get(row.id);
      // Empty columns come back as null, which the form (and the update schema) treat as
      // absent: keep the form's own blank instead.
      const stored = Object.fromEntries(Object.entries(full as Record<string, unknown>).filter(([, v]) => v !== null));
      // An older template's two fixed signatories become the first entries of the list.
      setEditForm({
        ...EMPTY_FORM,
        ...(stored as CertificateTemplateInput),
        signatories: templateSignatories(stored),
        signatory1Name: '', signatory1Title: '', signatory1SignatureImagePath: '',
        signatory2Name: '', signatory2Title: '', signatory2SignatureImagePath: '',
      });
      setEditTemplate(row);
    } catch (e) {
      toast.error(apiError(e));
    }
  }

  const rows = (data ?? []) as unknown as TemplateRow[];

  const columns: Column<TemplateRow>[] = [
    {
      key: 'templateName',
      header: 'Name',
      sortKey: 'templateName',
      render: (r) => (
        <span className="font-medium text-slate-800">
          {r.templateName}
          {r.isDefault && <Star className="inline ml-1 h-3 w-3 text-amber-500 fill-amber-500" />}
        </span>
      ),
    },
    { key: 'certificateType', header: 'Type', sortKey: 'certificateType' },
    { key: 'orientation', header: 'Orientation', sortKey: 'orientation' },
    { key: 'pageSize', header: 'Size', sortKey: 'pageSize' },
    {
      key: 'status',
      header: 'Status',
      sortKey: 'isActive',
      render: (r) => <Badge tone={r.isActive ? 'APPROVED' : 'default'}>{r.isActive ? 'Active' : 'Inactive'}</Badge>,
    },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        canWrite ? (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="outline" onClick={() => openEdit(r)}>
              Edit
            </Button>
            <Button size="sm" variant="outline" title="Preview PDF" onClick={() => svc.certificateTemplates.previewPdf(r.id)}>
              <FileText className="h-4 w-4" />
            </Button>
            <Button size="sm" variant="outline" title="Duplicate" onClick={() => duplicateMutation.mutate(r.id)}>
              <Copy className="h-4 w-4" />
            </Button>
            {!r.isDefault && (
              <Button size="sm" variant="outline" title="Set as default" onClick={() => setDefaultMutation.mutate(r.id)}>
                <Star className="h-4 w-4" />
              </Button>
            )}
            <Button size="sm" variant="outline" className="text-red-600 hover:text-red-700" title="Delete" onClick={() => setDeleteTarget(r)}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => svc.certificateTemplates.previewPdf(r.id)}>
            <FileText className="h-4 w-4" /> Preview
          </Button>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Certificate Templates"
        description="Design and manage certificate templates used for issuing training certificates."
        actions={
          canWrite && (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> New Template
            </Button>
          )
        }
      />

      <DataTable
        columns={columns}
        rows={rows}
        loading={isLoading}
        emptyText="No certificate templates found. Create one to get started."
      />

      {/* Create */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New Certificate Template"
        className="max-w-4xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={createMutation.isPending || !createForm.templateName}
              onClick={() => createMutation.mutate(createForm)}
            >
              {createMutation.isPending ? 'Creating…' : 'Create Template'}
            </Button>
          </>
        }
      >
        <TemplateForm form={createForm} onChange={setCreateForm} />
      </Dialog>

      {/* Edit */}
      <Dialog
        open={!!editTemplate}
        onClose={() => setEditTemplate(null)}
        title={`Edit Template — ${editTemplate?.templateName ?? ''}`}
        className="max-w-4xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditTemplate(null)} disabled={updateMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={updateMutation.isPending || !editForm.templateName}
              onClick={() => editTemplate && updateMutation.mutate({ id: editTemplate.id, body: editForm })}
            >
              {updateMutation.isPending ? 'Saving…' : 'Save Changes'}
            </Button>
          </>
        }
      >
        <TemplateForm form={editForm} onChange={setEditForm} />
      </Dialog>

      {/* Delete confirmation */}
      <Dialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title={`Delete Template — ${deleteTarget?.templateName ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleteMutation.isPending}>
              Cancel
            </Button>
            <Button
              className="bg-red-600 hover:bg-red-700 text-white"
              disabled={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              {deleteMutation.isPending ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          Are you sure you want to delete <strong>{deleteTarget?.templateName}</strong>? This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}
