import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Printer } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column, type TableSort } from '@/components/common/DataTable';
import { StatusCardFilter } from '@/components/common/StatusCardFilter';
import { sortTableRows } from '@/lib/tableSort';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { PageLoader } from '@/components/ui/spinner';
import { CvDocument } from '@/components/common/CvDocument';
import { CvReviewActions } from '@/components/common/CvReviewActions';
import { svc } from '@/services';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';
import { useAuthStore } from '@/store/authStore';

interface TeamRow {
  id: string;
  fullName: string;
  employeeId: string;
  departmentName?: string | null;
  functionalRole?: string | null;
  hasCv: boolean;
  cvStatus?: string | null;
}
interface CvHeader { employeeName: string; employeeCode: string; departmentName?: string | null; functionalRole?: string | null }
interface LanguageItem { language?: string; read?: boolean; write?: boolean; understand?: boolean }
interface CvData {
  version?: number;
  languagesKnown?: string | null;
  languages?: LanguageItem[];
  qualifications?: { year?: string; degree?: string; specialization?: string; institute?: string }[];
  currentRole?: string | null;
  currentResponsibilities?: string | null;
  experience?: { organisation?: string; role?: string; tenureFrom?: string; tenureTo?: string; responsibilities?: string }[];
  trainings?: { detail?: string }[];
  publications?: { detail?: string }[];
  status?: string | null;
  reviewComment?: string | null;
}

const CV_STATUS_TONE: Record<string, string> = { APPROVED: 'COMPLETED', REJECTED: 'REJECTED', SUBMITTED: 'IN_PROGRESS', DRAFT: 'PENDING' };
const cvStatusLabel = (s?: string | null) =>
  s === 'SUBMITTED' ? 'Submitted' : s ? s.charAt(0) + s.slice(1).toLowerCase() : '';

/** One bucket per row; the status cards count and filter with it, so a card equals its rows. */
type CvBucket = 'all' | 'none' | 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
const cvBucket = (r: TeamRow): Exclude<CvBucket, 'all'> => {
  if (!r.hasCv) return 'none';
  const s = r.cvStatus ?? 'DRAFT';
  return s === 'SUBMITTED' || s === 'APPROVED' || s === 'REJECTED' ? s : 'DRAFT';
};

export default function TeamCVsPage() {
  const canPrint = useAuthStore((s) => s.hasPermission)('cv', 'print');
  const canExport = useAuthStore((s) => s.hasPermission)('cv', 'export');
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [viewUserId, setViewUserId] = useState<string | null>(null);
  // CR-CV3: client-side filters over the loaded team list (name / employee code / dept / functional role / CV status).
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [frFilter, setFrFilter] = useState('');
  const [cvFilter, setCvFilter] = useState<CvBucket>('all');
  const [tableSort, setTableSort] = useState<TableSort | null>(null);

  // Load a large page so filtering operates over the full team, not just one page.
  const params = { page: 1, pageSize: 1000 };
  const { data, isLoading } = useQuery({ queryKey: ['team-cvs', params], queryFn: () => svc.cv.team(params) });

  const allRows = (data?.data ?? []) as unknown as TeamRow[];
  const deptOpts = useMemo(
    () => Array.from(new Set(allRows.map((r) => r.departmentName).filter(Boolean) as string[])).sort(),
    [allRows],
  );
  const frOpts = useMemo(
    () => Array.from(new Set(allRows.map((r) => r.functionalRole).filter(Boolean) as string[])).sort(),
    [allRows],
  );
  // Search / department / functional role narrow the team first; the cards then count and
  // filter within that, so their numbers follow the other filters.
  const scopedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((r) => {
      // Search across all visible text columns (name, employee id, functional role, department).
      if (q && !`${r.fullName} ${r.employeeId} ${r.functionalRole ?? ''} ${r.departmentName ?? ''}`.toLowerCase().includes(q)) return false;
      if (deptFilter && r.departmentName !== deptFilter) return false;
      if (frFilter && r.functionalRole !== frFilter) return false;
      return true;
    });
  }, [allRows, search, deptFilter, frFilter]);
  const cvCounts = useMemo(() => {
    const c = { all: scopedRows.length, none: 0, DRAFT: 0, SUBMITTED: 0, APPROVED: 0, REJECTED: 0 };
    for (const r of scopedRows) c[cvBucket(r)] += 1;
    return c;
  }, [scopedRows]);
  const filteredRows = useMemo(
    () => (cvFilter === 'all' ? scopedRows : scopedRows.filter((r) => cvBucket(r) === cvFilter)),
    [scopedRows, cvFilter],
  );
  // The whole team is loaded and paged here, so sort the full list before taking a page.
  const sortedRows = useMemo(() => sortTableRows(filteredRows, tableSort, (r, key) =>
    key === 'cv' ? ['none', 'DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED'].indexOf(cvBucket(r)) : (r as unknown as Record<string, string | null | undefined>)[key]),
  [filteredRows, tableSort]);
  const pageSize = 50;
  const pagedRows = sortedRows.slice((page - 1) * pageSize, page * pageSize);
  const { data: cvData, isLoading: cvLoading } = useQuery({
    queryKey: ['team-cv', viewUserId],
    queryFn: () => svc.cv.user(viewUserId as string) as unknown as Promise<{ header: CvHeader; cv: CvData | null; canReview?: boolean }>,
    enabled: !!viewUserId,
  });

  const columns: Column<TeamRow>[] = [
    { key: 'fullName', header: 'Name', sortKey: 'fullName' },
    { key: 'employeeId', header: 'Employee Code', sortKey: 'employeeId' },
    { key: 'functionalRole', header: 'Functional Role', sortKey: 'functionalRole', render: (r) => r.functionalRole ?? '—' },
    { key: 'departmentName', header: 'Department', sortKey: 'departmentName', render: (r) => r.departmentName ?? '—' },
    {
      key: 'hasCv',
      header: 'CV',
      sortKey: 'cv',
      render: (r) =>
        !r.hasCv ? (
          <Badge tone="PENDING">Not created</Badge>
        ) : (
          <Badge tone={CV_STATUS_TONE[r.cvStatus ?? 'DRAFT'] ?? 'default'}>{cvStatusLabel(r.cvStatus) || 'On file'}</Badge>
        ),
    },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) => (
        <Button size="sm" variant="ghost" onClick={() => setViewUserId(r.id)}>
          <Eye className="h-4 w-4" /> View CV
        </Button>
      ),
    },
  ];

  function handlePrint() {
    if (!viewUserId) return;
    void printDocument('cv', { userId: viewUserId });
  }

  return (
    <div>
      <PageHeader title="Team CVs" description="Curriculum vitae for your direct reports (supervisors) or everyone (admin)." />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search name or employee code…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          className="w-64"
        />
        <Select
          value={deptFilter}
          onChange={(e) => { setDeptFilter(e.target.value); setPage(1); }}
          className="w-48"
          options={[{ value: '', label: 'All departments' }, ...deptOpts.map((d) => ({ value: d, label: d }))]}
        />
        <Select
          value={frFilter}
          onChange={(e) => { setFrFilter(e.target.value); setPage(1); }}
          className="w-48"
          options={[{ value: '', label: 'All functional roles' }, ...frOpts.map((f) => ({ value: f, label: f }))]}
        />
        {(search || deptFilter || frFilter || cvFilter !== 'all') && (
          <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setDeptFilter(''); setFrFilter(''); setCvFilter('all'); setPage(1); }}>Clear</Button>
        )}
        <span className="ml-auto text-xs text-slate-500">{filteredRows.length} of {allRows.length}</span>
      </div>
      <StatusCardFilter
        label="Filter by CV status"
        value={cvFilter}
        onChange={(key) => { setCvFilter(key); setPage(1); }}
        cards={[
          { key: 'all', label: 'Team members', count: cvCounts.all, tone: 'text-slate-800', ariaLabel: 'Show all team members' },
          { key: 'none', label: 'No CV', count: cvCounts.none, tone: 'text-amber-600' },
          { key: 'DRAFT', label: 'Draft', count: cvCounts.DRAFT, tone: 'text-slate-600' },
          { key: 'SUBMITTED', label: 'Awaiting review', count: cvCounts.SUBMITTED, tone: 'text-blue-600' },
          { key: 'APPROVED', label: 'Approved', count: cvCounts.APPROVED, tone: 'text-green-600' },
          { key: 'REJECTED', label: 'Rejected', count: cvCounts.REJECTED, tone: 'text-red-600' },
        ]}
      />
      <DataTable
        columns={columns}
        rows={pagedRows}
        loading={isLoading}
        page={page}
        pageSize={pageSize}
        total={filteredRows.length}
        onPageChange={setPage}
        sort={tableSort}
        onSortChange={(next) => { setTableSort(next); setPage(1); }}
        emptyText={cvFilter === 'all' ? 'No team members found.' : 'No team members match this CV status.'}
      />

      <Dialog
        open={!!viewUserId}
        onClose={() => setViewUserId(null)}
        className="max-w-3xl"
        title={cvData?.header ? `CV — ${cvData.header.employeeName}` : 'Curriculum Vitae'}
        footer={
          <>
            {canPrint && <Button variant="outline" onClick={handlePrint} disabled={!cvData?.cv}>
              <Printer className="h-4 w-4" /> Print / PDF
            </Button>}
            {canExport && <Button variant="outline" disabled={!cvData?.cv || !viewUserId} onClick={() => void downloadDocumentPdf('cv-export', { userId: viewUserId })}>
              Export PDF
            </Button>}
            <Button variant="outline" onClick={() => setViewUserId(null)}>Close</Button>
          </>
        }
      >
        {cvLoading ? (
          <PageLoader />
        ) : !cvData?.cv ? (
          <p className="text-sm text-slate-500">This user has not created a CV yet.</p>
        ) : (
          <>
            {/* Option A: shared review block (status + approve/reject) — same on the member profile. */}
            {viewUserId && (
              <CvReviewActions
                userId={viewUserId}
                status={cvData.cv.status}
                reviewComment={cvData.cv.reviewComment}
                canReview={cvData.canReview}
                onReviewed={() => {
                  qc.invalidateQueries({ queryKey: ['team-cvs'] });
                  qc.invalidateQueries({ queryKey: ['team-cv', viewUserId] });
                }}
              />
            )}
            {/* C2: render the same formatted, read-only CV layout used on "My CV". */}
            <CvDocument header={cvData.header} cv={cvData.cv} />
          </>
        )}
      </Dialog>
    </div>
  );
}
