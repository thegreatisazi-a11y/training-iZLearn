import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Save, ClipboardCheck, Lock, Database, Network, KeyRound, Mail, Building2, Upload,
  ShieldCheck, Clock, Bell, SlidersHorizontal, BookOpen, type LucideIcon,
} from 'lucide-react';
import {
  CONFIG_GROUPS, SYSTEM_CONFIG_FIELDS, SYSTEM_CONFIG_FIELD, isSecretConfigKey, normalizeConfigValue,
  isConfigFieldActive, type ConfigField, type ConfigGroup,
} from '@izlearn/shared';
import DOMPurify from 'dompurify';
import { PageHeader } from '@/components/common/PageHeader';
import { ESignatureModal, type ESignaturePayload } from '@/components/common/ESignatureModal';
import { RichTextEditor } from '@/components/common/RichTextEditor';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Field, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Dialog } from '@/components/ui/dialog';
import { PageLoader } from '@/components/ui/spinner';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { svc } from '@/services';
import { MONTH_DAY_OPTIONS, WEEKDAYS, describeSchedule, isShortMonthDay, parseSchedule, scheduleToCron, type Schedule, type ScheduleKind } from '@/lib/schedule';

interface ConfigItem {
  key: string;
  /** '' for a secret: the stored value is never sent to the browser. */
  value: string;
  hasValue: boolean;
}

interface NotifSetting {
  type: string;
  module: string;
  moduleLabel: string;
  label: string;
  description: string;
  defaultSubject: string;
  defaultBodyHtml: string;
  variables: string[];
  enabled: boolean;
  subject: string | null;
  bodyHtml: string | null;
}

/**
 * Module 10: per-notification controls — enable/disable each templated email and
 * override its subject/body (with {{variables}}) per module. Catalog-driven.
 */
export function NotificationSettingsTab({ canWrite }: { canWrite: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['notif-settings'],
    queryFn: () => svc.systemConfig.listNotifications() as unknown as Promise<NotifSetting[]>,
  });
  const [editing, setEditing] = useState<NotifSetting | null>(null);
  const [viewing, setViewing] = useState<NotifSetting | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  // Every change (on/off or template) is a configuration change: reason + e-signature.
  const [pending, setPending] = useState<{ type: string; label: string; payload: Record<string, unknown>; closeEditor?: boolean } | null>(null);

  const mut = useMutation({
    mutationFn: ({ type, payload }: { type: string; payload: unknown }) => svc.systemConfig.updateNotification(type, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notif-settings'] });
      toast.success('Notification settings updated.');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  async function confirmPending(sig: ESignaturePayload) {
    if (!pending) return;
    await mut.mutateAsync({ type: pending.type, payload: { ...pending.payload, reasonForChange: sig.reason?.trim(), signature: sig } });
    if (pending.closeEditor) setEditing(null);
    setPending(null);
  }

  const groups = useMemo(() => {
    const map = new Map<string, NotifSetting[]>();
    for (const n of data ?? []) {
      if (!map.has(n.moduleLabel)) map.set(n.moduleLabel, []);
      map.get(n.moduleLabel)!.push(n);
    }
    return Array.from(map.entries());
  }, [data]);

  function openEdit(n: NotifSetting) {
    setEditing(n);
    setSubject(n.subject ?? n.defaultSubject);
    setBody(n.bodyHtml ?? n.defaultBodyHtml);
  }

  if (isLoading) return <PageLoader />;

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-600">
        Control which emails the system sends and customise each template per module. Use placeholders like <code className="rounded bg-slate-100 px-1">{'{{userName}}'}</code> — they are filled in when the email is sent. Leaving subject/body blank uses the built-in default.
      </p>
      {groups.map(([moduleLabel, items]) => (
        <Card key={moduleLabel}>
          <CardHeader>
            <CardTitle>{moduleLabel}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="divide-y divide-slate-100">
              {items.map((n) => (
                <div key={n.type} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-slate-800">{n.label}</span>
                      {n.enabled ? <Badge tone="APPROVED">On</Badge> : <Badge tone="default">Off</Badge>}
                      {(n.subject || n.bodyHtml) && <Badge tone="WAIVED">Custom template</Badge>}
                    </div>
                    <div className="text-xs text-slate-500">{n.description}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {canWrite && (
                      <label className="flex items-center gap-1.5 text-xs text-slate-600">
                        <input
                          type="checkbox"
                          checked={n.enabled}
                          onChange={(e) => setPending({ type: n.type, label: `${e.target.checked ? 'Turn on' : 'Turn off'}: ${n.label}`, payload: { enabled: e.target.checked } })}
                        />
                        Enabled
                      </label>
                    )}
                    <Button size="sm" variant="outline" onClick={() => setViewing(n)}>View template</Button>
                    {canWrite && <Button size="sm" variant="outline" onClick={() => openEdit(n)}>Edit template</Button>}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}

      <Dialog open={!!viewing} onClose={() => setViewing(null)} className="max-w-3xl"
        title={viewing ? `Email Preview — ${viewing.label}` : 'Email Preview'}
        footer={<Button variant="outline" onClick={() => setViewing(null)}>Close</Button>}>
        {viewing && <div className="space-y-3">
          <p className="text-sm"><strong>Subject:</strong> {viewing.subject ?? viewing.defaultSubject}</p>
          <p className="text-xs text-slate-500">Placeholders are replaced with the recipient’s details when the email is sent.</p>
          <div className="prose-sm rounded-md border border-slate-200 p-4 text-sm"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(viewing.bodyHtml ?? viewing.defaultBodyHtml) }} />
        </div>}
      </Dialog>

      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        className="max-w-3xl"
        title={editing ? `Email Template — ${editing.label}` : 'Email Template'}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>Close</Button>
            {canWrite && editing && <Button variant="outline" onClick={() => {
              setSubject(editing.defaultSubject);
              setBody(editing.defaultBodyHtml);
            }}>Load default template</Button>}
            {canWrite && editing && (
              <Button
                disabled={mut.isPending}
                onClick={() => setPending({ type: editing.type, label: `Save template: ${editing.label}`, closeEditor: true, payload: {
                  subject: subject.trim() === editing.defaultSubject.trim() ? null : subject.trim() || null,
                  bodyHtml: body.trim() === editing.defaultBodyHtml.trim() ? null : body.trim() || null,
                } })}
              >
                {mut.isPending ? 'Saving…' : 'Save Template'}
              </Button>
            )}
          </>
        }
      >
        {editing && (
          <div className="space-y-3">
            <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span className="font-medium">Available variables:</span>{' '}
              {editing.variables.map((v) => (
                <code key={v} className="mr-1 rounded bg-white px-1 ring-1 ring-slate-200">{`{{${v}}}`}</code>
              ))}
            </div>
            <Field label="Subject" hint={`Default: ${editing.defaultSubject}`}>
              <Input value={subject} disabled={!canWrite} onChange={(e) => setSubject(e.target.value)} placeholder={editing.defaultSubject} />
            </Field>
            <Field label="Body" hint="Leave blank to use the built-in default body.">
              {canWrite ? (
                <RichTextEditor value={body} onChange={setBody} minHeightClass="min-h-[240px]" />
              ) : (
                <div className="prose-sm rounded-md border border-slate-200 p-3 text-sm" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(body || '<em class="text-slate-400">Default template</em>') }} />
              )}
            </Field>
          </div>
        )}
      </Dialog>

      <ESignatureModal
        open={!!pending}
        onClose={() => setPending(null)}
        onConfirm={confirmPending}
        title={pending ? `Sign to ${pending.label.charAt(0).toLowerCase()}${pending.label.slice(1)}` : 'Sign'}
        defaultMeaning="Approved"
        requireReason
      />
    </div>
  );
}

const GROUP_ICONS: Record<ConfigGroup, LucideIcon> = {
  password: KeyRound,
  session: Clock,
  auth: Lock,
  reminder: Bell,
  org: Building2,
  system: SlidersHorizontal,
  ldap: Network,
  smtp: Mail,
  backup: Database,
  upload: Upload,
  security: ShieldCheck,
  assessment: ClipboardCheck,
  material: BookOpen,
};

/** Small on/off switch matching the Roles permission editor. */
function Toggle({ on, disabled, onClick, label }: { on: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-primary' : 'bg-slate-300'}`}
    >
      <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  );
}

/** The same check the server runs on save; returns the message to show, or ''. */
function validationError(key: string, value: string): string {
  try {
    normalizeConfigValue(key, value);
    return '';
  } catch (e) {
    return (e as Error).message.replace(/^[^:]*:\s*/, '');
  }
}

/** Every IANA time zone the browser knows, for a searchable picker instead of free text. */
const TIME_ZONES: string[] = (() => {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  try { return supported ? supported('timeZone') : []; } catch { return []; }
})();

const SCHEDULE_KINDS = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'custom', label: 'Custom (advanced)' },
];

/**
 * A cron setting as a plain schedule: how often, which day, what time. The value is still
 * the cron expression; "Custom" shows it for schedules the form cannot express.
 */
function SchedulePicker({ id, value, disabled, timezone, onChange }: {
  id: string; value: string; disabled: boolean; timezone: string; onChange: (cron: string) => void;
}) {
  const parsed = parseSchedule(value);
  // Custom stays chosen while its expression is typed, even if it happens to match a simple
  // shape. Not seeded from the first value: settings load after the first render.
  const [chosenCustom, setCustom] = useState(false);
  const schedule: Schedule = chosenCustom ? { ...parsed, kind: 'custom', cron: value } : parsed;
  const update = (patch: Partial<Schedule>) => onChange(scheduleToCron({ ...schedule, ...patch }));
  const summary = describeSchedule(value);

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select id={id} className="w-48" unsorted options={SCHEDULE_KINDS} value={schedule.kind} disabled={disabled}
          onChange={(e) => {
            const kind = e.target.value as ScheduleKind;
            setCustom(kind === 'custom');
            if (kind === 'custom') return;
            const base = parsed.kind === 'custom' ? { time: '01:00', weekday: 0, monthDay: 1 } : parsed;
            onChange(scheduleToCron({ ...schedule, ...base, kind }));
          }} />
        {schedule.kind === 'weekly' && (
          <Select aria-label="Day of the week" className="w-40" unsorted disabled={disabled} value={String(schedule.weekday)}
            options={WEEKDAYS.map((d, i) => ({ value: String(i), label: `on ${d}` }))}
            onChange={(e) => update({ weekday: Number(e.target.value) })} />
        )}
        {schedule.kind === 'monthly' && (
          <Select aria-label="Day of the month" className="w-40" unsorted disabled={disabled} value={String(schedule.monthDay)}
            options={MONTH_DAY_OPTIONS}
            onChange={(e) => update({ monthDay: e.target.value === 'L' ? 'L' : Number(e.target.value) })} />
        )}
        {schedule.kind !== 'custom' && (
          <>
            <span className="text-sm text-slate-600">at</span>
            <Input aria-label="Time" type="time" className="w-32" value={schedule.time} disabled={disabled}
              onChange={(e) => e.target.value && update({ time: e.target.value })} />
          </>
        )}
      </div>
      {schedule.kind === 'custom' && (
        <div>
          <Input aria-label="Cron expression" value={value} disabled={disabled} placeholder="0 2 * * *" onChange={(e) => onChange(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">Five fields: minute, hour, day of month, month, day of week. For example, 0 2 * * 1-5 runs at 02:00 Monday to Friday.</p>
        </div>
      )}
      {summary && <p className="text-xs text-slate-500">{summary} ({timezone}).</p>}
      {schedule.kind === 'monthly' && isShortMonthDay(schedule.monthDay) && (
        <p className="text-xs text-amber-700">Months without this day are skipped. Choose “on the last day” to run every month.</p>
      )}
    </div>
  );
}

/**
 * One setting, rendered from its definition (SYSTEM_CONFIG_FIELDS): a switch, a number with
 * its range and unit, a password box that never shows the stored secret, or text — with the
 * server's own validation shown as you type.
 */
function SettingField({ field, item, value, dirty, disabled, inactiveNote, timezone, onChange }: {
  field: ConfigField; item: ConfigItem; value: string; dirty: boolean; disabled: boolean;
  /** Why the field cannot be edited right now (a setting it depends on is off), or ''. */
  inactiveNote: string; timezone: string; onChange: (v: string) => void;
}) {
  const error = dirty && !inactiveNote ? validationError(field.key, value) : '';
  const id = `cfg-${field.key}`;
  const range = field.type === 'integer' && field.min !== undefined ? `${field.min}–${field.max}${field.unit ? ` ${field.unit}` : ''}` : field.unit;
  return (
    <div className={`border-t border-slate-100 pt-3 first:border-0 first:pt-0 ${inactiveNote ? 'opacity-60' : ''}`} aria-disabled={!!inactiveNote || undefined}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <label htmlFor={id} className="text-sm font-medium text-slate-800">
            {field.label}
            {field.required && <span className="ml-0.5 text-red-600" title="Required: cannot be left empty">*</span>}
          </label>
          <div className="mt-0.5 text-xs text-slate-500">{field.description}</div>
        </div>
        {field.type === 'boolean' && (
          <div className="flex shrink-0 items-center gap-2">
            <span className={`text-xs font-medium ${value === 'true' ? 'text-green-700' : 'text-slate-400'}`}>{value === 'true' ? 'On' : 'Off'}</span>
            <Toggle label={field.label} on={value === 'true'} disabled={disabled} onClick={() => onChange(value === 'true' ? 'false' : 'true')} />
          </div>
        )}
      </div>
      {field.type === 'secret' && (
        <div className="mt-2 flex items-center gap-2">
          <Input
            id={id}
            type="password"
            autoComplete="new-password"
            value={value}
            disabled={disabled}
            placeholder={item.hasValue ? 'Saved — type to replace' : 'Not set'}
            onChange={(e) => onChange(e.target.value)}
          />
          {item.hasValue && !disabled && (
            <Button size="sm" variant="outline" type="button" onClick={() => onChange('')} title="Remove the stored password when you save">
              {dirty && value === '' ? 'Will be cleared' : 'Clear'}
            </Button>
          )}
        </div>
      )}
      {field.type === 'cron' && <SchedulePicker id={id} value={value} disabled={disabled} timezone={timezone} onChange={onChange} />}
      {field.type === 'timezone' && TIME_ZONES.length > 0 && (
        <div className="mt-2">
          <Select id={id} className="w-full" disabled={disabled} value={value}
            options={(TIME_ZONES.includes(value) || !value ? TIME_ZONES : [value, ...TIME_ZONES]).map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
            onChange={(e) => onChange(e.target.value)} />
        </div>
      )}
      {field.type !== 'boolean' && field.type !== 'secret' && field.type !== 'image' && field.type !== 'cron'
        && !(field.type === 'timezone' && TIME_ZONES.length > 0) && (
        <div className="mt-2 flex items-center gap-2">
          <Input
            id={id}
            type={field.type === 'integer' || field.type === 'decimal' ? 'number' : 'text'}
            min={field.type === 'integer' || field.type === 'decimal' ? field.min : undefined}
            max={field.type === 'integer' ? field.max : undefined}
            step={field.type === 'decimal' ? 'any' : field.type === 'integer' ? 1 : undefined}
            value={value}
            disabled={disabled}
            aria-invalid={!!error}
            onChange={(e) => onChange(e.target.value)}
          />
          {range && <span className="shrink-0 text-xs text-slate-500">{range}</span>}
        </div>
      )}
      {inactiveNote && <p className="mt-1 text-xs text-slate-500">{inactiveNote}</p>}
      {error && <p className="mt-1 text-xs text-red-600" role="alert">{error}</p>}
    </div>
  );
}

/** "Turn on X to change this." for the outermost setting that keeps `key` out of use, or ''. */
function inactiveNoteFor(key: string, values: Record<string, string>): string {
  if (isConfigFieldActive(key, values)) return '';
  let blocker = '';
  for (let dep = SYSTEM_CONFIG_FIELD[key]?.dependsOn; dep; dep = SYSTEM_CONFIG_FIELD[dep]?.dependsOn) {
    const v = values[dep];
    const on = SYSTEM_CONFIG_FIELD[dep]?.type === 'boolean' ? v === 'true' : (v ?? '').trim() !== '';
    if (v !== undefined && !on) blocker = dep;
  }
  const f = blocker ? SYSTEM_CONFIG_FIELD[blocker] : undefined;
  if (!f) return '';
  return f.type === 'boolean' ? `Turn on “${f.label}” to change this.` : `Fill in “${f.label}” to change this.`;
}

/** Organisation logo: preview, upload (PNG/JPEG ≤ 1 MB) or remove — each signed with a reason. */
function LogoField({ field, value, disabled }: { field: ConfigField; value: string; disabled: boolean }) {
  const qc = useQueryClient();
  const [pending, setPending] = useState<{ dataUrl: string; label: string } | null>(null);
  const preview = useQuery({
    queryKey: ['org-logo', value],
    enabled: !!value,
    queryFn: () => svc.systemConfig.logo() as Promise<{ dataUrl: string }>,
  });

  function pick(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) return toast.error('Choose a PNG or JPEG image.');
    if (file.size > 1024 * 1024) return toast.error('The logo must be at most 1 MB.');
    const reader = new FileReader();
    reader.onload = () => setPending({ dataUrl: String(reader.result), label: 'upload the organisation logo' });
    reader.readAsDataURL(file);
  }

  async function confirm(sig: ESignaturePayload) {
    if (!pending) return;
    try {
      await svc.systemConfig.updateLogo({ dataUrl: pending.dataUrl, reasonForChange: sig.reason?.trim(), signature: sig });
      toast.success(pending.dataUrl ? 'Logo updated.' : 'Logo removed.');
      qc.invalidateQueries({ queryKey: ['system-config'] });
      qc.invalidateQueries({ queryKey: ['org-logo'] });
      setPending(null);
    } catch (e) {
      toast.error(apiError(e));
      throw e;
    }
  }

  return (
    <div className="border-t border-slate-100 pt-3 first:border-0 first:pt-0">
      <div className="text-sm font-medium text-slate-800">{field.label}</div>
      <div className="mt-0.5 text-xs text-slate-500">{field.description}</div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <div className="flex h-14 min-w-[7rem] items-center justify-center rounded-md border border-slate-200 bg-white px-2">
          {preview.data?.dataUrl ? <img src={preview.data.dataUrl} alt="Organisation logo" className="max-h-12" /> : <span className="text-xs text-slate-400">No logo</span>}
        </div>
        {!disabled && (
          <>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">
              <Upload className="h-4 w-4" /> {value ? 'Replace' : 'Upload'}
              {/* display:none, not sr-only: an sr-only input is absolutely positioned with no
                  positioned parent, so when the file dialog closes the browser scrolls the
                  overflow-hidden app shell to reach it and leaves a blank band on screen. */}
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            {value && <Button size="sm" variant="outline" onClick={() => setPending({ dataUrl: '', label: 'remove the organisation logo' })}>Remove</Button>}
          </>
        )}
      </div>
      <ESignatureModal open={!!pending} onClose={() => setPending(null)} onConfirm={confirm}
        title={pending ? `Sign to ${pending.label}` : 'Sign'} defaultMeaning="Approved" requireReason />
    </div>
  );
}

export default function SystemConfigPage() {
  const qc = useQueryClient();
  const canWrite = useAuthStore((s) => s.hasPermission)('systemConfig', 'edit');
  const refreshSettings = useAuthStore((s) => s.refreshSettings);
  const [tab, setTab] = useState<'settings' | 'notifications'>('settings');

  const { data, isLoading } = useQuery({ queryKey: ['system-config'], queryFn: () => svc.systemConfig.list() as unknown as Promise<ConfigItem[]> });

  const [values, setValues] = useState<Record<string, string>>({});
  const [reasonOpen, setReasonOpen] = useState(false);
  const [esignOpen, setEsignOpen] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (data) {
      setValues(Object.fromEntries(data.map((c) => [c.key, c.value])));
    }
  }, [data]);

  const items = useMemo(() => new Map((data ?? []).map((c) => [c.key, c])), [data]);

  const groups = useMemo(() => {
    const map = new Map<ConfigGroup, ConfigField[]>();
    for (const field of SYSTEM_CONFIG_FIELDS) {
      if (field.hidden || !items.has(field.key)) continue;
      if (!map.has(field.group)) map.set(field.group, []);
      map.get(field.group)!.push(field);
    }
    return Array.from(map.entries());
  }, [items]);

  // A secret's stored value is never sent to the browser (it arrives as ''), so it is
  // "changed" only once something is typed — or Clear is pressed.
  const [clearedSecrets, setClearedSecrets] = useState<Set<string>>(new Set());
  const isDirty = (c: ConfigItem) => {
    if (SYSTEM_CONFIG_FIELD[c.key]?.type === 'image') return false; // saved by its own control
    // A setting greyed out by its switch keeps its stored value: an edit made before the
    // switch was turned off is not saved (or validated) with it.
    if (!isConfigFieldActive(c.key, values)) return false;
    if (isSecretConfigKey(c.key)) return (values[c.key] ?? '') !== '' || clearedSecrets.has(c.key);
    return values[c.key] !== c.value;
  };
  const dirtyItems = useMemo(
    () => (data ?? []).filter(isDirty).map((c) => ({ key: c.key, value: values[c.key] ?? '' })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, values, clearedSecrets],
  );
  const invalid = dirtyItems.filter((i) => validationError(i.key, i.value));

  const saveMutation = useMutation({
    mutationFn: (body: unknown) => svc.systemConfig.update(body),
    onSuccess: () => {
      setClearedSecrets(new Set());
      qc.invalidateQueries({ queryKey: ['system-config'] });
      // The time zone, lock timeout and password length apply in this browser at once too.
      void refreshSettings();
      toast.success('Configuration saved.');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  async function confirmSave(signature: ESignaturePayload) {
    await saveMutation.mutateAsync({ items: dirtyItems, reasonForChange: reason.trim(), signature });
  }

  if (isLoading || !data) return <PageLoader />;

  return (
    <div>
      <PageHeader
        title="System Configuration"
        description="Manage application-wide settings and notification emails. Every change is e-signed, needs a reason and is recorded in the audit trail. Changes apply immediately."
        actions={
          canWrite && tab === 'settings' && (
            <Button
              disabled={dirtyItems.length === 0 || invalid.length > 0}
              title={invalid.length ? 'Correct the highlighted settings first.' : undefined}
              onClick={() => {
                setReason('');
                setReasonOpen(true);
              }}
            >
              <Save className="h-4 w-4" /> Save All{dirtyItems.length ? ` (${dirtyItems.length})` : ''}
            </Button>
          )
        }
      />

      <div className="mb-4">
        <Tabs
          tabs={[
            { key: 'settings', label: 'Settings' },
            { key: 'notifications', label: 'Notifications & Email Templates' },
          ]}
          value={tab}
          onChange={(k) => setTab(k as typeof tab)}
        />
      </div>

      {tab === 'notifications' ? (
        <NotificationSettingsTab canWrite={canWrite} />
      ) : (
        <>
        <p className="mb-3 text-xs text-slate-500"><span className="text-red-600">*</span> Required: these settings cannot be left empty.</p>
        <div className="grid items-start gap-5 md:grid-cols-2">
          {groups.map(([group, fields]) => {
            const Icon = GROUP_ICONS[group] ?? SlidersHorizontal;
            return (
              <Card key={group}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <Icon className="h-4 w-4" />
                    </span>
                    {CONFIG_GROUPS[group]}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {fields.map((field) => {
                      const item = items.get(field.key)!;
                      const inactiveNote = inactiveNoteFor(field.key, values);
                      return field.type === 'image' ? (
                        <LogoField key={field.key} field={field} value={item.value} disabled={!canWrite} />
                      ) : (
                        <SettingField
                          key={field.key}
                          field={field}
                          item={item}
                          value={values[field.key] ?? ''}
                          dirty={isDirty(item)}
                          disabled={!canWrite || !!inactiveNote}
                          inactiveNote={inactiveNote}
                          timezone={items.get('system.timezone')?.value || 'Asia/Kolkata'}
                          onChange={(val) => {
                            if (field.type === 'secret') {
                              setClearedSecrets((s) => {
                                const next = new Set(s);
                                if (val === '') next.add(field.key); else next.delete(field.key);
                                return next;
                              });
                            }
                            setValues((v) => ({ ...v, [field.key]: val }));
                          }}
                        />
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
        </>
      )}

      <Dialog
        open={reasonOpen}
        onClose={() => setReasonOpen(false)}
        title="Save Configuration"
        footer={
          <>
            <Button variant="outline" onClick={() => setReasonOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={reason.trim().length < 5}
              onClick={() => {
                setReasonOpen(false);
                setEsignOpen(true);
              }}
            >
              Continue to Sign
            </Button>
          </>
        }
      >
        <p className="mb-2 text-sm text-slate-600">{dirtyItems.length} setting(s) will be updated:</p>
        <ul className="mb-3 list-disc pl-5 text-sm text-slate-700">
          {dirtyItems.map((i) => {
            const f = SYSTEM_CONFIG_FIELD[i.key];
            return <li key={i.key}>{CONFIG_GROUPS[f.group]} → {f.label}{f.type === 'secret' ? (i.value ? ' (new password)' : ' (cleared)') : ''}</li>;
          })}
        </ul>
        <Field label="Reason for change (required)">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Describe why these settings are being changed…" />
        </Field>
      </Dialog>

      <ESignatureModal
        open={esignOpen}
        onClose={() => setEsignOpen(false)}
        onConfirm={confirmSave}
        title="Sign to Save Configuration"
        defaultMeaning="Approved"
      />
    </div>
  );
}
