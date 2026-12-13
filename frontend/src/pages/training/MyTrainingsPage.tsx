import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { GraduationCap } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column, type TableSort } from '@/components/common/DataTable';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { svc } from '@/services';
import { formatDate } from '@/lib/format';
import { toast } from '@/store/uiStore';
import { apiError } from '@/lib/axios';
import { sortTableRows } from '@/lib/tableSort';
import { StatusCardFilter } from '@/components/common/StatusCardFilter';
import { trainingBucket, type TrainingBucket } from '@/pages/team/teamTrainingFilter';

interface RetakeRequest {
  id: string;
  assignmentId: string;
  status: string;
}

interface MyTraining {
  id: string;
  topicId: string;
  status: string;
  dueDate: string | null;
  refresherDueDate: string | null;
  // Per-row version: a completed row keeps the version it was completed at; an actionable
  // row shows the course's current version. Falls back to the course's current version.
  topicVersion?: number | null;
  topic: {
    id: string;
    title: string;
    topicNumber?: string | null;
    topicCode: string;
    currentVersion: number;
    status: string;
    trainingType: string;
    /** D6: a course can carry several training types; show them all. */
    trainingTypes?: string[];
    durationMinutes?: number | null;
  } | null;
  result: { isPassed: boolean; score: number | null; attempts: number } | null;
}

const STATUS_TONE: Record<string, string> = {
  PENDING: 'PENDING',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  OVERDUE: 'REJECTED',
  BLOCKED: 'REJECTED',
  WAIVED: 'WAIVED',
};

/** The shared training bucket (completed / pending / overdue / blocked / not required). */
const bucketOf = (t: MyTraining) => trainingBucket({ status: t.status, isPassed: !!t.result?.isPassed, isBlocked: t.status === 'BLOCKED' });

export default function MyTrainingsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  // Allow the dashboard tiles to deep-link into a pre-filtered view (?filter=pending, etc.).
  const initialFilter = (['pending', 'completed', 'overdue', 'blocked', 'notRequired'] as const).find((f) => f === searchParams.get('filter')) ?? 'all';
  const [filter, setFilter] = useState<TrainingBucket>(initialFilter);
  const [tableSort, setTableSort] = useState<TableSort | null>(null);
  const [retakeFor, setRetakeFor] = useState<MyTraining | null>(null);
  const [justification, setJustification] = useState('');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['my-trainings'],
    queryFn: () => svc.assignments.mine() as unknown as Promise<MyTraining[]>,
    // An assignment may have been added by another user since this page was last opened.
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const { data: retakes } = useQuery({ queryKey: ['my-retakes'], queryFn: () => svc.retake.mine() as unknown as Promise<RetakeRequest[]> });

  // assignmentId -> latest pending retake status, so a blocked row shows "requested".
  const pendingByAssignment = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of retakes ?? []) {
      if (r.status === 'PENDING_APPROVAL') m.set(r.assignmentId, r.status);
    }
    return m;
  }, [retakes]);

  const retakeMutation = useMutation({
    mutationFn: (body: unknown) => svc.retake.create(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-retakes'] });
      toast.success(
        retakeFor?.status === 'OVERDUE'
          ? 'Access request submitted to your supervisor.'
          : 'Retake request submitted to your supervisor.',
      );
      setRetakeFor(null);
      setJustification('');
    },
    onError: (e) => toast.error(apiError(e)),
  });

  const rows = useMemo(() => {
    const all = (data ?? []).filter((t) => t.topic); // only show trainings whose course still exists
    return filter === 'all' ? all : all.filter((t) => bucketOf(t) === filter);
  }, [data, filter]);
  const sortedRows = useMemo(() => sortTableRows(rows, tableSort, (row, key) => {
    switch (key) {
      case 'topicNumber': return row.topic?.topicNumber || row.topic?.topicCode;
      case 'title': return row.topic?.title;
      case 'trainingType': return row.topic?.trainingType;
      case 'durationMinutes': return row.topic?.durationMinutes;
      case 'version': return row.topicVersion ?? row.topic?.currentVersion;
      case 'status': return row.status;
      case 'dueDate': return row.dueDate;
      default: return null;
    }
  }), [rows, tableSort]);

  const counts = useMemo(() => {
    // Same buckets as a supervisor's view of this learner (TeamMemberPage), so both agree.
    const all = (data ?? []).filter((t) => t.topic);
    const c = { total: all.length, completed: 0, pending: 0, overdue: 0, blocked: 0, notRequired: 0 };
    for (const t of all) c[bucketOf(t)] += 1;
    return c;
  }, [data]);

  const columns: Column<MyTraining>[] = [
    { key: 'num', header: 'Course No.', sortKey: 'topicNumber', render: (r) => <span className="font-mono text-xs">{r.topic?.topicNumber || r.topic?.topicCode}</span> },
    { key: 'title', header: 'Training', sortKey: 'title', render: (r) => <span className="font-medium text-slate-800">{r.topic?.title}</span> },
    {
      key: 'type',
      header: 'Type',
      sortKey: 'trainingType',
      // Show every training type the course carries, not just the primary one.
      render: (r) => {
        const codes = r.topic?.trainingTypes?.length ? r.topic.trainingTypes : [r.topic?.trainingType];
        return codes.filter(Boolean).map((c) => (c as string).replace(/_/g, ' ')).join(', ') || '—';
      },
    },
    { key: 'duration', header: 'Duration', sortKey: 'durationMinutes', render: (r) => (r.topic?.durationMinutes ? `${r.topic.durationMinutes} min` : '—') },
    { key: 'version', header: 'Version', sortKey: 'version', render: (r) => `v${r.topicVersion ?? r.topic?.currentVersion ?? '—'}` },
    { key: 'status', header: 'Status', sortKey: 'status', render: (r) => <Badge tone={STATUS_TONE[r.status] ?? 'default'}>{r.status.replace(/_/g, ' ')}</Badge> },
    { key: 'due', header: 'Due', sortKey: 'dueDate', render: (r) => (r.status === 'COMPLETED' && r.refresherDueDate
      // A completed course with a refresher interval is due again on this date.
      ? <span className="text-purple-700">Refresher {formatDate(r.refresherDueDate)}</span>
      : formatDate(r.dueDate)) },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (r) => {
        const done = r.status === 'COMPLETED' || r.result?.isPassed;
        if (done) return <Badge tone="COMPLETED">{r.result?.score != null ? `Passed · ${r.result.score}%` : 'Completed'}</Badge>;
        if (r.status === 'BLOCKED') {
          if (pendingByAssignment.has(r.id)) {
            return <span className="text-xs text-amber-600">Retake requested</span>;
          }
          return (
            <div className="flex flex-col items-end gap-1">
              <span className="text-xs text-red-600">Blocked — max attempts reached</span>
              <Button size="sm" variant="outline" onClick={() => setRetakeFor(r)}>Request retake</Button>
            </div>
          );
        }
        // Overdue: the course is locked until the supervisor re-opens it (same flow as retake).
        if (r.status === 'OVERDUE') {
          if (pendingByAssignment.has(r.id)) {
            return <span className="text-xs text-amber-600">Access requested</span>;
          }
          return (
            <div className="flex flex-col items-end gap-1">
              <span className="text-xs text-red-600">Overdue — past due date</span>
              <Button size="sm" variant="outline" onClick={() => setRetakeFor(r)}>Request access</Button>
            </div>
          );
        }
        return (
          <Button size="sm" onClick={() => navigate(`/assessments/take/${r.topicId}`)}>
            {r.status === 'IN_PROGRESS' ? 'Continue' : 'Start Training'}
          </Button>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader title="My Trainings" description="Your assigned trainings, due dates, status and completion." />

      {isError && (
        <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          Unable to load your assigned trainings. {apiError(error)}{' '}
          <button type="button" className="underline" onClick={() => refetch()}>Retry</button>
        </div>
      )}

      <StatusCardFilter
        label="Filter assigned trainings"
        itemNoun="trainings"
        value={filter}
        onChange={setFilter}
        cards={[
          { key: 'all', label: 'Assigned', count: counts.total, tone: 'text-slate-800' },
          { key: 'completed', label: 'Completed', count: counts.completed, tone: 'text-green-600' },
          { key: 'pending', label: 'In progress / pending', count: counts.pending, tone: 'text-amber-600' },
          { key: 'overdue', label: 'Overdue', count: counts.overdue, tone: 'text-red-600' },
          { key: 'blocked', label: 'Blocked', count: counts.blocked, tone: 'text-red-600' },
          // Rare for a learner; shown only when they actually have such a training.
          ...(counts.notRequired ? [{ key: 'notRequired' as const, label: 'Not required', count: counts.notRequired, tone: 'text-slate-600' }] : []),
        ]}
      />

      <DataTable
        columns={columns}
        rows={sortedRows}
        sort={tableSort}
        onSortChange={setTableSort}
        loading={isLoading}
        emptyText={isError ? 'Assigned trainings could not be loaded.' : 'You have no assigned trainings.'}
      />
      <p className="mt-3 flex items-center gap-1 text-xs text-slate-400"><GraduationCap className="h-3.5 w-3.5" /> Click Start Training to read the material and take the assessment.</p>

      {/* Request dialog — retake (blocked) or access (overdue). */}
      <Dialog
        open={!!retakeFor}
        onClose={() => setRetakeFor(null)}
        title={`${retakeFor?.status === 'OVERDUE' ? 'Request Access' : 'Request Retake'} — ${[retakeFor?.topic?.topicNumber || retakeFor?.topic?.topicCode, retakeFor?.topic?.title].filter(Boolean).join(' – ')}`}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRetakeFor(null)}>Cancel</Button>
            <Button
              disabled={justification.trim().length < 5 || retakeMutation.isPending}
              onClick={() => retakeFor && retakeMutation.mutate({ assignmentId: retakeFor.id, justification: justification.trim() })}
            >
              Submit request
            </Button>
          </div>
        }
      >
        <p className="mb-3 text-sm text-slate-600">
          {retakeFor?.status === 'OVERDUE'
            ? 'This training is past its due date and is locked. You need to submit the request to your supervisor for approval.'
            : 'You have reached the maximum attempts for this assessment. Explain why you should be allowed to retake it — your request will be sent to your supervisor for approval.'}
        </p>
        <textarea
          className="w-full rounded-md border border-slate-300 p-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          rows={4}
          placeholder={`Reason for requesting ${retakeFor?.status === 'OVERDUE' ? 'access' : 'a retake'} (min 5 characters)…`}
          value={justification}
          onChange={(e) => setJustification(e.target.value)}
        />
      </Dialog>
    </div>
  );
}
