import type { ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import ReusableInput from '@/components/reusables/Input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import TooltipButton from '@/components/reusables/TooltipButton';

interface TableFiltersProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  searchLabel?: string;
  searchTooltip?: string;
  children?: ReactNode;
  className?: string;
}

export default function TableFilters({
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Search…',
  searchLabel = 'Search table',
  searchTooltip,
  children,
  className,
}: TableFiltersProps) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {children && <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>}
      <div className="relative ml-auto w-full min-w-40 max-w-64">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        {searchTooltip ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <ReusableInput
                  value={searchValue}
                  onChange={(event) => onSearchChange(event.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label={searchLabel}
                  maxLength={200}
                  className="h-9 pl-9 pr-9"
                />
              }
            />
            <TooltipContent>{searchTooltip}</TooltipContent>
          </Tooltip>
        ) : (
          <ReusableInput
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchLabel}
            maxLength={200}
            className="h-9 pl-9 pr-9"
          />
        )}
        {searchValue && (
          <TooltipButton
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-1 top-1/2 size-7 -translate-y-1/2"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            tooltip="Clear search"
          >
            <X className="size-4" aria-hidden="true" />
          </TooltipButton>
        )}
      </div>
    </div>
  );
}
