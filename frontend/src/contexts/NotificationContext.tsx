import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { apiRequest } from '@/api/client';
import type { Notification, NotificationType } from '@/types/notification-types';

interface NotificationContextValue {
  notifications: Notification[];
  unreadCount: number;
  markSeen: () => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

const POLL_INTERVAL_MS = 20_000;
const MAX_NOTIFICATIONS = 30;

const TERMINAL_TYPES: Record<string, NotificationType> = {
  complete: 'run_complete',
  complete_with_failures: 'run_complete_with_failures',
  failed: 'run_failed',
};

const MESSAGE: Record<NotificationType, (runId: string) => string> = {
  run_complete: (runId) => `Run ${runId.slice(0, 8)} completed successfully.`,
  run_complete_with_failures: (runId) => `Run ${runId.slice(0, 8)} completed with some failures.`,
  run_failed: (runId) => `Run ${runId.slice(0, 8)} failed.`,
};

// There's no backend here, so there's no server-side event log either. Instead: poll the
// run list and diff each run's status against what we saw last poll, synthesizing a
// notification the first time a run is observed transitioning into a terminal state. This
// is a session-local approximation of the old activity feed, not a persisted one -- it
// resets on reload, which is an acceptable trade for not needing any backend state at all.
export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const lastStatuses = useRef<Map<string, string> | null>(null);

  const poll = useCallback(async () => {
    try {
      const { runs } = await apiRequest<{ runs: { id: string; status: string }[] }>('/runs?limit=50&offset=0');
      const seeding = lastStatuses.current === null;
      const previous = lastStatuses.current ?? new Map<string, string>();
      const next = new Map<string, string>();
      const fresh: Notification[] = [];

      for (const run of runs) {
        next.set(run.id, run.status);
        const type = TERMINAL_TYPES[run.status];
        if (!seeding && type && previous.get(run.id) !== run.status) {
          fresh.push({
            id: `${run.id}:${run.status}`,
            type,
            message: MESSAGE[type](run.id),
            run_id: run.id,
            created_at: new Date().toISOString(),
          });
        }
      }

      lastStatuses.current = next;
      if (fresh.length) {
        setNotifications((current) => [...fresh, ...current].slice(0, MAX_NOTIFICATIONS));
        setUnreadCount((count) => count + fresh.length);
      }
    } catch {
      /* transient failures here shouldn't surface as a page-level error */
    }
  }, []);

  useEffect(() => {
    void poll();
    const id = setInterval(poll, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [poll]);

  const markSeen = useCallback(() => setUnreadCount(0), []);

  return (
    <NotificationContext.Provider value={{ notifications, unreadCount, markSeen }}>{children}</NotificationContext.Provider>
  );
}

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications() must be used within <NotificationProvider>');
  return ctx;
}
