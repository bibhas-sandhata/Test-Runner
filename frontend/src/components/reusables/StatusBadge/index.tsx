import { Badge } from '@/components/ui/badge';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<string, string> = {
  running: 'bg-[var(--warning)]/10 text-[var(--warning)]', // in progress: amber (GitHub Actions/CircleCI convention)
  active: 'bg-[var(--success)]/10 text-[var(--success)]', // executing job: green, like PASS
  pending: 'bg-primary/10 text-primary',
  generating: 'bg-[var(--warning)]/10 text-[var(--warning)]',
  generated: 'bg-muted text-muted-foreground', // awaiting a manual start: neutral, like "queued"
  aggregating: 'bg-[var(--warning)]/10 text-[var(--warning)]',
  complete: 'bg-[var(--success)]/10 text-[var(--success)]',
  completed: 'bg-[var(--success)]/10 text-[var(--success)]',
  done: 'bg-[var(--success)]/10 text-[var(--success)]',
  complete_with_failures: 'bg-[var(--warning)]/10 text-[var(--warning)]',
  cancelled: 'bg-muted text-muted-foreground',
  paused: 'bg-[var(--warning)]/10 text-[var(--warning)]',
  dead: 'bg-destructive/10 text-destructive',
  failed: 'bg-destructive/10 text-destructive',
  pass: 'bg-[var(--success)]/10 text-[var(--success)]',
  fail: 'bg-destructive/10 text-destructive',
  error: 'bg-[var(--warning)]/10 text-[var(--warning)]',
};

// A status pill with the app's own tone mapping -- shadcn's Badge only ships
// default/secondary/destructive/outline, none of which cover "pass/running/warning" states.
export default function StatusBadge({ status, className }: { status: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" className={cn('border-transparent', STATUS_CLASS[status] ?? 'bg-muted text-muted-foreground', className)}>
      {t(`status.${status}`, { defaultValue: status.replace(/_/g, ' ') })}
    </Badge>
  );
}
