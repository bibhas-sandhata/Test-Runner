import { cn } from '@/lib/utils';

export type ResultStatus = 'pass' | 'fail';

const PILL: Record<ResultStatus, string> = {
  pass: 'bg-[var(--success)]/12 text-[var(--success)] ring-[var(--success)]/30',
  fail: 'bg-destructive/10 text-destructive ring-destructive/30',
};

/** promptfoo-style PASS / FAIL label for a test result. */
export default function ResultPill({ status, className }: { status: ResultStatus; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset',
        PILL[status],
        className
      )}
    >
      {status}
    </span>
  );
}
