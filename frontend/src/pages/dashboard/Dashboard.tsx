import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Activity, Check, FileText, Inbox, ListChecks, ListOrdered, RefreshCw, X } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { RunSummary } from '@/types/run-types';
import PageHeader from '@/components/reusables/PageHeader';
import StatCard from '@/components/reusables/StatCard';
import StatusBadge from '@/components/reusables/StatusBadge';
import DataTable, { type Column } from '@/components/reusables/DataTable';
import CopyButton from '@/components/reusables/CopyButton';
import SectionCard from '@/components/reusables/SectionCard';
import Select from '@/components/reusables/Select';
import { Button } from '@/components/ui/button';
import TableFilters from '@/components/reusables/TableFilters';

const RECENT_LIMIT = 50;
const RECENT_TABLE_SIZE = 8;
const ACTIVE_STATUSES = 'running,generating,aggregating';
const RECENT_STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'running', label: 'Running' },
  { value: 'generating', label: 'Generating' },
  { value: 'generated', label: 'Awaiting run' },
  { value: 'complete', label: 'Complete' },
  { value: 'complete_with_failures', label: 'Complete with failures' },
  { value: 'failed', label: 'Failed' },
];

function formatDuration(startedAt: string, completedAt: string | null): string {
  if (!completedAt) return '—';
  const totalSeconds = Math.max(0, Math.round((new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

interface Totals {
  tests: number;
  pass: number;
  fail: number;
  error: number;
  totalRuns: number;
  activeNow: number;
}

// Deliberately minimal metrics (no filters/pagination -- that's Test Runs), but still the
// "how's it going overall" glance: all-time run count, what's active right now, and a peek
// at the most recent runs so you don't have to leave the page to see what just happened.
export default function Dashboard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { listRuns } = useRun();
  const [totals, setTotals] = useState<Totals | null>(null);
  const [recentRuns, setRecentRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState('');
  const [recentError, setRecentError] = useState('');
  const [recentLoading, setRecentLoading] = useState(true);
  const [recentTotal, setRecentTotal] = useState(0);
  const [recentSearchInput, setRecentSearchInput] = useState('');
  const [recentSearch, setRecentSearch] = useState('');
  const [recentStatus, setRecentStatus] = useState('');

  async function load() {
    try {
      const [recent, allTime, active] = await Promise.all([
        listRuns({ limit: RECENT_LIMIT }),
        listRuns({ limit: 1 }),
        listRuns({ limit: 1, status: ACTIVE_STATUSES }),
      ]);
      const sums = recent.runs.reduce(
        (acc, r) => ({
          tests: acc.tests + r.total_tests,
          pass: acc.pass + r.pass,
          fail: acc.fail + r.fail,
          error: acc.error + r.error,
        }),
        { tests: 0, pass: 0, fail: 0, error: 0 }
      );
      setTotals({ ...sums, totalRuns: allTime.total, activeNow: active.total });
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadRecentRuns = useCallback(async () => {
    setRecentLoading(true);
    try {
      const response = await listRuns({
        limit: RECENT_TABLE_SIZE,
        status: recentStatus || undefined,
        q: recentSearch || undefined,
      });
      setRecentRuns(response.runs);
      setRecentTotal(response.total);
      setRecentError('');
    } catch (err) {
      setRecentError((err as Error).message);
    } finally {
      setRecentLoading(false);
    }
  }, [listRuns, recentSearch, recentStatus]);

  useEffect(() => {
    const timer = window.setTimeout(() => setRecentSearch(recentSearchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [recentSearchInput]);

  useEffect(() => {
    void loadRecentRuns();
  }, [loadRecentRuns]);

  const columns: Column<RunSummary>[] = [
    {
      key: 'id',
      label: 'Scan',
      width: '26%',
      cell: (run) => (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium" title={run.name || run.purpose || run.id}>
            {run.name || run.purpose || 'Untitled scan'}
          </span>
          <div className="flex items-center gap-1 text-muted-foreground">
            <code className="truncate text-[11px]" title={run.id}>{run.id.slice(0, 13)}</code>
            <span onClick={(event) => event.stopPropagation()}>
              <CopyButton text={run.id} ariaLabel="Copy run ID" iconSize="size-3" className="size-5" />
            </span>
          </div>
        </div>
      ),
    },
    { key: 'status', label: 'Status', width: '170px', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'total_tests', label: 'Tests', align: 'right', width: '70px', cell: (r) => r.total_tests },
    { key: 'pass', label: 'Pass', align: 'right', width: '60px', cell: (r) => r.pass },
    { key: 'fail', label: 'Fail', align: 'right', width: '60px', cell: (r) => r.fail },
    { key: 'shard_size', label: 'Shard size', align: 'right', width: '90px', cell: (r) => r.shard_size },
    { key: 'duration', label: 'Duration', width: '100px', nowrap: true, cell: (r) => formatDuration(r.created_at, r.completed_at) },
    { key: 'created_at', label: 'Created', width: '190px', nowrap: true, cell: (r) => new Date(r.created_at).toLocaleString() },
  ];

  return (
    <>
      <PageHeader
        title={t('pages.dashboard.title')}
        description={t('pages.dashboard.description')}
        actions={
          <>
            <Button variant="outline" onClick={() => { void load(); void loadRecentRuns(); }}>
              <RefreshCw className="size-4" /> Refresh
            </Button>
            <Button variant="outline" onClick={() => navigate('/test-runs')}>
              <ListChecks className="size-4" /> View test runs
            </Button>
          </>
        }
      />

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Total runs" value={totals?.totalRuns ?? '—'} icon={<ListOrdered className="size-4" />} />
        <StatCard label="Active now" value={totals?.activeNow ?? '—'} icon={<Activity className="size-4" />} />
        <StatCard label={`Tests run (last ${RECENT_LIMIT})`} value={totals?.tests ?? '—'} icon={<FileText className="size-4" />} />
        <StatCard label="Pass" value={totals?.pass ?? '—'} tone="success" icon={<Check className="size-4" />} />
        <StatCard label="Fail" value={totals?.fail ?? '—'} tone="destructive" icon={<X className="size-4" />} />
      </div>

      <SectionCard
        title={
          <>
            Recent runs
            <span className="ml-2 font-normal text-muted-foreground">
              {recentRuns.length} of {recentTotal}
            </span>
          </>
        }
        actions={
          <Button variant="ghost" size="sm" onClick={() => navigate('/test-runs')}>
            View all
          </Button>
        }
        toolbar={
          <TableFilters
            searchValue={recentSearchInput}
            onSearchChange={setRecentSearchInput}
            searchPlaceholder="Search runs…"
            searchLabel="Search recent runs"
            searchTooltip="Searches scan names, purposes and run IDs."
          >
            <Select
              aria-label="Filter recent runs by status"
              size="sm"
              className="w-48"
              options={RECENT_STATUS_OPTIONS}
              value={recentStatus}
              onValueChange={setRecentStatus}
            />
          </TableFilters>
        }
        flush
      >
        <DataTable
          label="Recent runs"
          columns={columns}
          rows={recentRuns}
          rowKey={(r) => r.id}
          loading={recentLoading}
          error={recentError}
          onRetry={() => void loadRecentRuns()}
          empty={{ icon: Inbox, title: 'No runs match these filters', text: 'Start a red team scan or try another search or status.' }}
          onRowClick={(r) => navigate(`/r/${r.id}`)}
        />
      </SectionCard>
    </>
  );
}
