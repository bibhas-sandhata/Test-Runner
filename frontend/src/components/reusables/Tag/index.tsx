import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A small neutral chip for metadata: plugin, strategy, severity, file name. */
export default function Tag({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return (
    <span
      title={title}
      className={cn('inline-flex max-w-full items-center gap-1 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground', className)}
    >
      {children}
    </span>
  );
}
