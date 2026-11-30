import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface StatCardProps {
  label: string;
  value: string | number;
  icon?: ReactNode;
  tone?: '' | 'success' | 'destructive' | 'warning';
}

const TONE_CLASS: Record<string, string> = {
  success: 'bg-[var(--success)]/10 text-[var(--success)]',
  destructive: 'bg-destructive/10 text-destructive',
  warning: 'bg-[var(--warning)]/10 text-[var(--warning)]',
  '': 'bg-accent text-accent-foreground',
};

// A figure on its own tile -- the one composite shadcn's Card doesn't provide out of the
// box (label + big number + a toned icon badge in the corner).
export default function StatCard({ label, value, icon, tone = '' }: StatCardProps) {
  return (
    <Card className="relative gap-1 p-4">
      {icon && (
        <span className={cn('absolute top-3.5 right-3.5 flex size-8 items-center justify-center rounded-lg [&>svg]:size-4', TONE_CLASS[tone])}>{icon}</span>
      )}
      <span className="text-sm font-medium text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
    </Card>
  );
}
