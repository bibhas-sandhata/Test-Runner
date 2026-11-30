import type { LucideIcon } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

export interface Choice<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: LucideIcon;
}

interface ChoiceGroupProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: Choice<T>[];
  /** cards = icon + title + description tiles; pills = compact buttons. */
  variant?: 'cards' | 'pills';
  ariaLabel: string;
  className?: string;
}

/**
 * Single-select choice built on shadcn's ToggleGroup (outline variant), using shadcn's own
 * selected state -- no custom borders. Exactly one option stays selected.
 */
export default function ChoiceGroup<T extends string>({ value, onChange, options, variant = 'pills', ariaLabel, className }: ChoiceGroupProps<T>) {
  const cards = variant === 'cards';
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      variant="outline"
      value={[value]}
      // Base UI reports the new selection as an array; ignore attempts to deselect the active item.
      onValueChange={(next: unknown[]) => {
        const picked = next[0] as T | undefined;
        if (picked !== undefined && picked !== value) onChange(picked);
      }}
      className={cn(cards && 'grid w-full auto-rows-fr grid-cols-2 lg:grid-cols-4', className)}
    >
      {options.map((o) => {
        const Icon = o.icon;
        return (
          <ToggleGroupItem
            key={o.value}
            value={o.value}
            aria-label={o.label}
            className={cn(cards && 'h-full w-full items-start justify-start gap-3 p-3 text-left whitespace-normal')}
          >
            {cards ? (
              <>
                {Icon && <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{o.label}</span>
                  {o.description && <span className="block text-xs font-normal text-muted-foreground">{o.description}</span>}
                </span>
              </>
            ) : (
              o.label
            )}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}
