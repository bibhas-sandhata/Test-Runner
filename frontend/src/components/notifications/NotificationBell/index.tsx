import { useNavigate } from 'react-router-dom';
import { Bell, CheckCircle2, TriangleAlert, XCircle } from 'lucide-react';
import { useNotifications } from '@/contexts/NotificationContext';
import type { Notification } from '@/types/notification-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const ICON: Record<Notification['type'], typeof CheckCircle2> = {
  run_complete: CheckCircle2,
  run_complete_with_failures: TriangleAlert,
  run_failed: XCircle,
};

const ICON_CLASS: Record<Notification['type'], string> = {
  run_complete: 'text-[var(--success)]',
  run_complete_with_failures: 'text-[var(--warning)]',
  run_failed: 'text-destructive',
};

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// Run lifecycle events (completed / failed), polled by NotificationContext -- an activity
// feed, not a per-item inbox, so opening the bell just clears the unread count rather than
// marking individual rows read.
export default function NotificationBell() {
  const navigate = useNavigate();
  const { notifications, unreadCount, markSeen } = useNotifications();

  return (
    <DropdownMenu onOpenChange={(open) => open && markSeen()}>
      <Tooltip>
        <TooltipTrigger render={<DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="relative aria-expanded:bg-muted" />} />}>
          <Bell />
          {unreadCount > 0 && (
            <Badge className="absolute -right-1 -top-1 h-4 min-w-4 justify-center rounded-full px-1 text-[10px]">
              {unreadCount > 9 ? '9+' : unreadCount}
            </Badge>
          )}
        </TooltipTrigger>
        <TooltipContent>Notifications</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={8} className="w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Notifications</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {notifications.length === 0 ? (
          <div className="px-2 py-6 text-center text-sm text-muted-foreground">No notifications yet</div>
        ) : (
          <DropdownMenuGroup>
            {notifications.map((n) => {
              const Icon = ICON[n.type];
              return (
                <DropdownMenuItem
                  key={n.id}
                  className={cn('items-start gap-2 whitespace-normal py-2', n.run_id && 'cursor-pointer')}
                  onClick={() => n.run_id && navigate(`/r/${n.run_id}`)}
                >
                  <Icon className={cn('mt-0.5 size-4 shrink-0', ICON_CLASS[n.type])} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-snug">{n.message}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{timeAgo(n.created_at)}</div>
                  </div>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
