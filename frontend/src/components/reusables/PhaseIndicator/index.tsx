import { CheckCircle2, ChevronRight, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface PhaseStep {
  key: string;
  label: string;
  icon?: LucideIcon;
}

interface PhaseIndicatorProps {
  steps: PhaseStep[];
  currentPhase: string;
  donePhase?: string;
  className?: string;
}

export default function PhaseIndicator({ steps, currentPhase, donePhase = 'done', className }: PhaseIndicatorProps) {
  const currentIndex = currentPhase === donePhase ? steps.length : steps.findIndex((step) => step.key === currentPhase);

  return (
    <ol className={cn('flex items-center gap-2', className)} aria-label="Progress">
      {steps.map((step, index) => {
        const isDone = currentPhase === donePhase || (currentIndex >= 0 && index < currentIndex);
        const isActive = index === currentIndex;
        const Icon = step.icon;

        return (
          <li key={step.key} className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors',
                isDone && 'border-[var(--success)]/40 bg-[var(--success)]/12 text-[var(--success)]',
                isActive && 'border-primary bg-primary text-primary-foreground',
                !isDone && !isActive && 'border-border bg-muted text-muted-foreground'
              )}
              aria-current={isActive ? 'step' : undefined}
              title={step.label}
            >
              {isDone ? <CheckCircle2 className="size-4" aria-hidden="true" /> : Icon ? <Icon className="size-3.5" aria-hidden="true" /> : index + 1}
            </span>
            <span className={cn('hidden truncate text-xs sm:block', isDone || isActive ? 'font-medium text-foreground' : 'text-muted-foreground')}>
              {step.label}
            </span>
            {index < steps.length - 1 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}
