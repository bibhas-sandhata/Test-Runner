import { lazy, Suspense } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import AppShell from './components/layout/AppShell';
import TopLoaderFallback from './components/reusables/TopLoaderFallback';

const Dashboard = lazy(() => import('./pages/dashboard/Dashboard'));
const TestRuns = lazy(() => import('./pages/runs/TestRuns'));
const NewRun = lazy(() => import('./pages/runs/NewRun'));
const RunDetail = lazy(() => import('./pages/runs/RunDetail'));
const ShardDetail = lazy(() => import('./pages/runs/ShardDetail'));
const TestCaseDetail = lazy(() => import('./pages/runs/TestCaseDetail'));
const QueueDashboard = lazy(() => import('./pages/admin/QueueDashboard'));
const LiveQueue = lazy(() => import('./pages/admin/LiveQueue'));

function titleFor(pathname: string): string {
  if (pathname.startsWith('/r/')) return 'titles.runDetail';
  if (pathname === '/new') return 'titles.newScan';
  if (pathname === '/test-runs') return 'titles.testRuns';
  if (pathname === '/queue') return 'titles.queue';
  if (pathname === '/live') return 'titles.live';
  return 'titles.dashboard';
}

// Note: the frontend's own client-side routes deliberately avoid "/runs/*" -- that's the
// backend's JSON API path, on a different origin (see api/client.ts), but
// keeping run detail at "/r/:id" still avoids any accidental confusion between the two.
export default function App() {
  const location = useLocation();

  return (
    <Suspense fallback={<TopLoaderFallback />}>
      <Routes>
        {/* Standalone, full-bleed pages: dense reading material (shard logs, raw test case
            JSON/output) benefits from the full viewport, so these skip AppShell's nav sidebar
            and topbar entirely rather than competing with them for width. Each owns its own
            minimal header with a "back" action instead. */}
        <Route path="/r/:id/shards" element={<ShardDetail />} />
        <Route path="/r/:id/shards/:shardIndex" element={<ShardDetail />} />
        <Route path="/r/:id/tests/:testIndex" element={<TestCaseDetail />} />
        <Route
          path="/*"
          element={
            <AppShell title={titleFor(location.pathname)}>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/test-runs" element={<TestRuns />} />
                <Route path="/new" element={<NewRun />} />
                <Route path="/r/:id" element={<RunDetail />} />
                <Route path="/queue" element={<QueueDashboard />} />
                <Route path="/live" element={<LiveQueue />} />
              </Routes>
            </AppShell>
          }
        />
      </Routes>
    </Suspense>
  );
}
