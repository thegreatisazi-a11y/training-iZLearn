import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FileUp, Sheet } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { PageLoader } from '@/components/ui/spinner';
import { ESignatureModal, type ESignaturePayload } from '@/components/common/ESignatureModal';
import { RichTextEditor, importWordToHtml, importExcelToHtml } from '@/components/common/RichTextEditor';
import { svc } from '@/services';
import { apiError } from '@/lib/axios';
import { toast } from '@/store/uiStore';
import { useAuthStore } from '@/store/authStore';

interface JDTemplate {
  id: string;
  title: string;
  content?: string;
  functionalRoleId?: string | null;
  departmentId?: string | null;
  version?: number | null;
}

/**
 * I6: full-page JD template designer (the app menu stays visible). A "Word-like"
 * rich-text editor plus Word (.docx) and Excel (.xlsx) import. Creating is e-sign-free;
 * editing an existing template is a controlled change (reason + electronic signature).
 */
export default function JDTemplateEditorPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canAssign = useAuthStore((s) => s.hasPermission)('jobDescription', 'assign');

  const [form, setForm] = useState({ functionalRoleId: '', departmentId: '', title: '', content: '' });
  const [reason, setReason] = useState('');
  const [signOpen, setSignOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [saveMode, setSaveMode] = useState<'TEMPLATE_ONLY' | 'ISSUE_REVISIONS'>('TEMPLATE_ONLY');

  const { data: lookups, isError: lookupError, refetch: reloadLookups } = useQuery({ queryKey: ['jd-form-lookups'], queryFn: () => svc.jds.formLookups() });
  const functionalRoleOptions = (lookups?.functionalRoles ?? []).map((d) => ({ value: d.id, label: d.displayName }));
  const departmentOptions = (lookups?.departments ?? []).map((d) => ({ value: d.id, label: d.name }));

  // Edit mode: load the template BY ID (L-J9 — not from a 200-row list cache that would
  // silently show a blank form beyond 200 templates).
  const { data: tpl, isLoading, isError, refetch } = useQuery({
    queryKey: ['jd-template', id],
    queryFn: () => svc.jds.getTemplate(id as string) as unknown as Promise<JDTemplate>,
    enabled: isEdit && !!id,
  });
  useEffect(() => {
    if (!isEdit || !tpl) return;
    setForm({
      functionalRoleId: tpl.functionalRoleId ?? '',
      departmentId: tpl.departmentId ?? '',
      title: tpl.title,
      content: tpl.content ?? '',
    });
  }, [isEdit, tpl]);

  const createMut = useMutation({
    mutationFn: () =>
      svc.jds.createTemplate({
        functionalRoleId: form.functionalRoleId,
        departmentId: form.departmentId || undefined,
        title: form.title,
        content: form.content,
      }),
    onSuccess: () => {
      toast.success('Template created');
      qc.invalidateQueries({ queryKey: ['jd-templates'] });
      navigate('/job-descriptions');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const updateMut = useMutation({
    mutationFn: (sig: ESignaturePayload) =>
      svc.jds.updateTemplate(id as string, {
        functionalRoleId: form.functionalRoleId,
        departmentId: form.departmentId || undefined,
        title: form.title,
        content: form.content,
        reasonForChange: reason.trim(),
        signature: sig,
        saveMode,
        expectedVersion: tpl?.version ?? 1,
      }) as unknown as Promise<{ version: number; issuedCount: number; failedCount: number; notificationFailedCount: number; issuanceError: boolean }>,
    onSuccess: (res) => {
      if (res.issuanceError || res.failedCount) toast.error(`Template v${res.version} saved. ${res.issuedCount} revisions issued; ${res.issuanceError ? 'revisions could not all be issued' : `${res.failedCount} could not be issued`}. Check the assigned JDs.`);
      else if (res.notificationFailedCount) toast.error(`Template v${res.version} saved and ${res.issuedCount} revisions issued, but ${res.notificationFailedCount} notifications could not be queued.`);
      else toast.success(saveMode === 'TEMPLATE_ONLY' ? `Template v${res.version} saved for future assignments.` : `Template v${res.version} saved; ${res.issuedCount} revisions issued for fresh acknowledgement.`);
      qc.invalidateQueries({ queryKey: ['jd-templates'] });
      // L-J8: the fan-out publishes new JD versions, so refresh the admin JD list too.
      qc.invalidateQueries({ queryKey: ['jds'] });
      qc.invalidateQueries({ queryKey: ['jd-template-history', id] });
      qc.invalidateQueries({ queryKey: ['jd-assignment-check'] });
      navigate('/job-descriptions');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  async function handleImport(kind: 'word' | 'excel', file: File | undefined) {
    if (!file) return;
    setImporting(true);
    try {
      const html = kind === 'word' ? await importWordToHtml(file) : await importExcelToHtml(file);
      // Append imported content so multiple files can be combined; editable afterwards.
      setForm((f) => ({ ...f, content: (f.content || '') + html }));
      toast.success(`${kind === 'word' ? 'Word' : 'Excel'} content imported — edit as needed.`);
    } catch (e) {
      toast.error(`Could not import the file: ${(e as Error).message}`);
    } finally {
      setImporting(false);
    }
  }

  const valid = !!form.functionalRoleId && !!form.title.trim() && !!form.content.trim();

  if (isEdit && isLoading) return <PageLoader />;
  if (isEdit && (isError || !tpl)) return <div role="alert">Unable to load this JD template. <Button variant="outline" onClick={() => void refetch()}>Retry</Button></div>;

  return (
    <div>
      <button className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700" onClick={() => navigate('/job-descriptions')}>
        <ArrowLeft className="h-4 w-4" /> Back to Job Descriptions
      </button>

      <PageHeader
        title={isEdit ? 'Edit JD Template' : 'New JD Template'}
        description="Design the Job Description layout. Import from Word/Excel or build it with the editor."
        actions={
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              <FileUp className="h-4 w-4" /> Import Word
              <input type="file" accept=".docx" className="hidden" disabled={importing} onChange={(e) => handleImport('word', e.target.files?.[0])} />
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              <Sheet className="h-4 w-4" /> Import Excel
              <input type="file" accept=".xlsx,.xls" className="hidden" disabled={importing} onChange={(e) => handleImport('excel', e.target.files?.[0])} />
            </label>
            <Button variant="outline" onClick={() => navigate('/job-descriptions')}>Cancel</Button>
            {isEdit ? (
              <>
                <Button variant="outline" disabled={!valid || reason.trim().length < 5 || updateMut.isPending || !lookups} onClick={() => { setSaveMode('TEMPLATE_ONLY'); setSignOpen(true); }}>Save template only</Button>
                {canAssign && <Button disabled={!valid || reason.trim().length < 5 || updateMut.isPending || !lookups} onClick={() => { setSaveMode('ISSUE_REVISIONS'); setSignOpen(true); }}>Save and issue revisions</Button>}
              </>
            ) : (
              <Button disabled={!valid || createMut.isPending || !lookups} onClick={() => createMut.mutate()}>{createMut.isPending ? 'Saving…' : 'Create Template'}</Button>
            )}
          </div>
        }
      />

      <Card className="mb-4">
        <CardContent>
          {lookupError && <p role="alert">Unable to load the JD role and department options. <Button variant="outline" onClick={() => void reloadLookups()}>Retry</Button></p>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Functional Role" required>
              <Select options={functionalRoleOptions} placeholder="Select…" value={form.functionalRoleId} onChange={(e) => setForm({ ...form, functionalRoleId: e.target.value })} />
            </Field>
            <Field label="Department (optional)">
              <Select options={[{ value: '', label: 'Any department' }, ...departmentOptions]} value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })} />
            </Field>
          </div>
          <Field label="Title" required>
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          <Field label="Content" required>
            <RichTextEditor value={form.content} onChange={(content) => setForm((f) => ({ ...f, content }))} />
          </Field>
          {isEdit && (
            <>
              <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Save template only updates the template for future assignments. Save and issue revisions replaces the content of current awaiting, acknowledged or returned JDs from this template within your assignment scope, including employee-specific changes, and requires fresh acknowledgement. Previous versions and return comments remain in Version History. Withdrawn and superseded JDs are excluded.
                {!canAssign && <p className="mt-2">Issuing revisions also requires Assign / Revise / Withdraw JDs permission.</p>}
              </div>
              <Field label="Reason for change" required>
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
              </Field>
            </>
          )}
        </CardContent>
      </Card>

      <ESignatureModal
        open={signOpen}
        onClose={() => setSignOpen(false)}
        title={saveMode === 'ISSUE_REVISIONS' ? 'Sign — Save template and issue revisions' : 'Sign — Save template only'}
        defaultMeaning="Approved"
        onConfirm={async (sig) => {
          await updateMut.mutateAsync(sig);
          setSignOpen(false);
        }}
      />
    </div>
  );
}
