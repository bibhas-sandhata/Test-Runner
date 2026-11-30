import type { ComponentType, ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface FilterTabOption {
  value: string;
  label: string;
  icon?: ComponentType<LucideProps>;
  count?: ReactNode;
}

interface FilterTabsProps {
  value: string;
  options: FilterTabOption[];
  onValueChange: (value: string) => void;
  ariaLabel: string;
  className?: string;
}

export default function FilterTabs({
  value,
  options,
  onValueChange,
  ariaLabel,
  className,
}: FilterTabsProps) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {options.map(({ value: optionValue, label, icon: Icon, count }) => {
        const selected = value === optionValue;

        return (
          <Button
            key={optionValue}
            type="button"
            aria-pressed={selected}
            variant={selected ? 'default' : 'outline'}
            size="sm"
            className="h-8 gap-1.5 px-3"
            onClick={() => onValueChange(optionValue)}
          >
            {Icon && <Icon className="size-3.5" aria-hidden="true" />}
            {label}
            {count !== undefined && <span className="text-xs tabular-nums opacity-75">{count}</span>}
          </Button>
        );
      })}
    </div>
  );
}
