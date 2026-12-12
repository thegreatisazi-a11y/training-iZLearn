import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Eye } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { ExportMenu } from '@/components/common/ExportMenu';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { DataTable, type Column } from '@/components/common/DataTable';
import { Button } from '@/components/ui/button';
import { Tabs } from '@/components/ui/tabs';
import { useAuthStore } from '@/store/authStore';
import { svc } from '@/services';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { formatDate } from '@/lib/format';
import { printPdfBlob } from '@/lib/print';

async function downloadCertificate(c: Certificate) {
  try {
    await svc.certificates.download(c.id, `${c.certificateNumber}.pdf`);
  } catch (e) {
    toast.error(apiError(e));
  }
}

async function printCertificate(c: Certificate) {
  try {
    const blob = await svc.certificates.blob(c.id);
    if (!printPdfBlob(blob)) toast.error('Please allow pop-ups to print this certificate.');
  } catch (e) {
    toast.error(apiError(e));
  }
}

// View a certificate PDF inline. Opens the tab synchronously (within the click) so it
// isn't blocked as a popup, then points it at the authed PDF blob once fetched.
async function viewCertificate(c: Certificate) {
  const win = window.open('', '_blank');
  try {
    const blob = await svc.certificates.blob(c.id);
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url;
    else await svc.certificates.download(c.id, `${c.certificateNumber}.pdf`); // popup blocked → download
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    win?.close();
    toast.error(apiError(e));
  }
}

interface Certificate {
  id: string;
  certificateNumber: string;
  topicId: string;
  topicTitle?: string;
  topicNumber?: string | null;
  issuedAt: string;
  certificateType: string;
  // Present only in the "Other Certificates" view.
  userFullName?: string | null;
  employeeId?: string | null;
}

function columns(opts?: { showEmployee?: boolean; canPrint?: boolean }): Column<Certificate>[] {
  const cols: Column<Certificate>[] = [];
  if (opts?.showEmployee) {
    cols.push({ key: 'employee', header: 'Employee', sortKey: 'employee', sortValue: (r) => r.userFullName, render: (r) => (r.userFullName ? `${r.userFullName}${r.employeeId ? ` (${r.employeeId})` : ''}` : '—') });
  }
  cols.push(
    { key: 'certificateNumber', header: 'Certificate No.', sortKey: 'certificateNumber' },
    // BUG-04: show "number – title".
    { key: 'topic', header: 'Course', sortKey: 'topic', sortValue: (r) => r.topicNumber ?? r.topicTitle, render: (r) => (r.topicNumber ? `${r.topicNumber} – ${r.topicTitle ?? r.topicId}` : r.topicTitle ?? r.topicId) },
    { key: 'issuedAt', header: 'Issued', sortKey: 'issuedAt', render: (r) => formatDate(r.issuedAt) },
    { key: 'certificateType', header: 'Type', sortKey: 'certificateType' },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) => (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => viewCertificate(r)}>
            <Eye className="h-4 w-4" /> View
          </Button>
          <Button size="sm" variant="outline" onClick={() => downloadCertificate(r)}>
            <Download className="h-4 w-4" /> Download
          </Button>
          {opts?.canPrint && <Button size="sm" variant="outline" onClick={() => printCertificate(r)}>Print</Button>}
        </div>
      ),
    },
  );
  return cols;
}

export default function CertificatesPage() {
  // R3: the "Other Certificates" view is gated on its own permission; the scope within it
  // (a supervisor sees their team, admin/coordinator see everyone) is enforced server-side.
  const canViewOthers = useAuthStore((s) => s.hasPermission('certificates', 'view_others') || s.hasPermission('certificates', 'view_all'));
  const canPrint = useAuthStore((s) => s.hasPermission)('certificates', 'print');
  const canExport = useAuthStore((s) => s.hasPermission)('certificates', 'export');
  const [tab, setTab] = useState<'mine' | 'others'>('mine');

  const mine = useQuery({ queryKey: ['certificates', 'mine'], queryFn: () => svc.certificates.listMine() as unknown as Promise<Certificate[]> });
  const others = useQuery({
    queryKey: ['certificates', 'others'],
    queryFn: () => svc.certificates.listOthers() as unknown as Promise<Certificate[]>,
    enabled: canViewOthers && tab === 'others',
  });

  return (
    <div>
      <PageHeader title="Certificates" description="View and download your training and induction certificates."
        actions={(canPrint || canExport) && <ExportMenu
          formats={[...(canExport ? (['csv', 'excel', 'pdf'] as const) : []), ...(canPrint ? (['print'] as const) : [])]}
          onSelect={(format) => {
            if (format === 'print') return void printDocument('certificates');
            if (format === 'pdf') return void downloadDocumentPdf('certificates-export');
            void svc.tableExport('certificates', {}, format === 'excel' ? 'xlsx' : 'csv').catch((e) => toast.error(apiError(e)));
          }} />} />

      {canViewOthers && (
        <div className="mb-4">
          <Tabs
            tabs={[
              { key: 'mine', label: 'My Certificates' },
              { key: 'others', label: 'Other Certificates' },
            ]}
            value={tab}
            onChange={(k) => setTab(k as 'mine' | 'others')}
          />
        </div>
      )}

      {tab === 'mine' ? (
        <DataTable columns={columns({ canPrint })} rows={mine.data ?? []} loading={mine.isLoading} emptyText="You have no certificates yet." />
      ) : (
        <DataTable columns={columns({ showEmployee: true, canPrint })} rows={others.data ?? []} loading={others.isLoading} emptyText="No certificates found." />
      )}
    </div>
  );
}
