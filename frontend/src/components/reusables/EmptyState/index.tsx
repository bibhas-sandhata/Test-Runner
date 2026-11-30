import type { ComponentType } from 'react';
import { Inbox, Loader2, type LucideProps } from 'lucide-react';
import { cn } from '@/lib/utils';

interface EmptyStateProps {
  icon?: ComponentType<LucideProps>;
  title: string;
  text?: string;
  compact?: boolean;
  /** Shows a spinner instead of the icon. */
  loading?: boolean;
}

/** Centered placeholder for empty lists and loading states. */
export default function EmptyState({ icon: IconComp = Inbox, title, text = '', compact = false, loading = false }: EmptyStateProps) {
  const Icon = loading ? Loader2 : IconComp;
  return (
    <div
      role={loading ? 'status' : undefined}
      className={cn('flex flex-col items-center gap-1 text-center text-sm text-muted-foreground', compact ? 'py-5' : 'py-10')}
    >
      <Icon className={cn('mb-1 size-5', loading && 'animate-spin')} />
      <div className="font-medium text-foreground">{title}</div>
      {text && <div>{text}</div>}
    </div>
  );
}
