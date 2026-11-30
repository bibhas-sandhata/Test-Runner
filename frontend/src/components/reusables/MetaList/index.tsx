import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface MetaItemProps {
  label: string;
  children: ReactNode;
  /** Native tooltip, e.g. the full value of a truncated one. */
  title?: string;
  className?: string;
}

/** A small muted label over its value -- for run/shard/job details. */
export function MetaItem({ label, children, title, className }: MetaItemProps) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-1 text-[13px] leading-5 font-medium" title={title}>
        {children}
      </div>
    </div>
  );
}

/** A wrapping row of MetaItems. */
export default function MetaList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap gap-x-10 gap-y-3', className)}>{children}</div>;
}
