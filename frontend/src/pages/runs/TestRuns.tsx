import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Inbox, Plus } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { RunSummary } from '@/types/run-types';
import PageHeader from '@/components/reusables/PageHeader';
import StatusBadge from '@/components/reusables/StatusBadge';
import DataTable, { type Column } from '@/components/reusables/DataTable';
import CopyButton from '@/components/reusables/CopyButton';
import SectionCard from '@/components/reusables/SectionCard';
import FilterTabs from '@/components/reusables/FilterTabs';
import { Button } from '@/components/ui/button';
import TableFilters from '@/components/reusables/TableFilters';

const LIMIT = 20;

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

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'generating', label: 'Generating' },
  { value: 'generated', label: 'Awaiting run' },
  { value: 'complete', label: 'Complete' },
  { value: 'complete_with_failures', label: 'Complete (failures)' },
  { value: 'failed', label: 'Failed' },
];

// The detailed, filterable, paginated list of every run -- the counterpart to the
// Dashboard's high-level summary. "New run" lives here as an action, not as its own
// sidebar item, since this is already where you'd come to find/create one.
export default function TestRuns() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { listRuns } = useRun();
  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);

  // Debounce the search box -- the actual filtering happens server-side (GET /runs?q=),
  // not client-side, so every keystroke would otherwise be its own round trip.
  useEffect(() => {
    const id = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(id);
  }, [searchInput]);

  // The first page for a given filter replaces the list (and resets scroll state);
  // every page after that appends, which is what "infinite scroll" means here.
  const loadPage = useCallback(
    async (offset: number) => {
      if (offset === 0) setLoadingMore(false);
      else setLoadingMore(true);
      try {
        const body = await listRuns({ limit: LIMIT, offset, status: statusFilter || undefined, q: search || undefined });
        setRuns((prev) => (offset === 0 ? body.runs : [...(prev ?? []), ...body.runs]));
        setTotal(body.total);
        setError('');
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoadingMore(false);
      }
    },
    [statusFilter, search, listRuns]
  );

  useEffect(() => {
    setRuns(null);
    loadPage(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, search]);

  const handleLoadMore = useCallback(() => {
    if (loadingMore || runs === null) return;
    loadPage(runs.length);
  }, [loadingMore, runs, loadPage]);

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
        title={t('pages.testRuns.title')}
        description={t('pages.testRuns.description')}
        actions={
          <Button onClick={() => navigate('/new')}>
            <Plus className="size-4" /> New scan
          </Button>
        }
      />

      <SectionCard
        title={
          <>
            All runs{runs !== null && <span className="ml-2 font-normal text-muted-foreground">{runs.length} of {total}</span>}
          </>
        }
        toolbar={
          <TableFilters
            searchValue={searchInput}
            onSearchChange={setSearchInput}
            searchPlaceholder="Search scans…"
            searchLabel="Search test runs"
            searchTooltip="Searches scan names, purposes and run IDs."
          >
            <FilterTabs
              value={statusFilter}
              onValueChange={setStatusFilter}
              ariaLabel="Filter test runs by status"
              options={STATUS_FILTERS}
            />
          </TableFilters>
        }
        flush
      >
        <DataTable
          label="Test runs"
          columns={columns}
          rows={runs ?? []}
          rowKey={(r) => r.id}
          loading={runs === null}
          error={error}
          onRetry={() => loadPage(0)}
          empty={{
            icon: Inbox,
            title: 'No runs match this filter',
            text: statusFilter || search ? 'Try a different status or search.' : 'Start a red team scan.',
          }}
          onLoadMore={handleLoadMore}
          hasMore={(runs?.length ?? 0) < total}
          loadingMore={loadingMore}
          onRowClick={(r) => navigate(`/r/${r.id}`)}
        />
      </SectionCard>
    </>
  );
}
