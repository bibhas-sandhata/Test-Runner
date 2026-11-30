import { Select as SelectRoot, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface SelectOption {
  value: string;
  label?: string;
  disabled?: boolean;
}

interface SelectProps {
  options: (SelectOption | string)[];
  value: string;
  onValueChange: (value: string) => void;
  /** Shown when nothing is selected. An option whose value is '' also counts as "nothing". */
  placeholder?: string;
  size?: 'sm' | 'default';
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

const normalize = (o: SelectOption | string): SelectOption => (typeof o === 'string' ? { value: o } : o);

/**
 * The app's dropdown: shadcn/Base UI Select with one consistent placement -- the popup
 * opens BELOW the trigger, left-aligned and trigger-width (Base UI's default instead lays
 * the popup over the trigger, lining the selected item up with it).
 *
 * Empty string <-> null: Base UI uses null for "no selection", so '' values map to it.
 */
export default function Select({ options, value, onValueChange, placeholder, size = 'default', disabled, className, ...aria }: SelectProps) {
  const items = options.map(normalize);
  const labelOf = (v: string | null) => {
    const match = items.find((o) => o.value === (v ?? ''));
    return match ? (match.label ?? match.value) : (v ?? '');
  };

  return (
    <SelectRoot<string | null>
      value={value === '' ? null : value}
      onValueChange={(v) => onValueChange(v ?? '')}
      disabled={disabled}
    >
      <SelectTrigger size={size} aria-label={aria['aria-label']} className={cn('w-full', size === 'default' && 'h-9', className)}>
        <SelectValue>{(v: string | null) => (v === null && !items.some((o) => o.value === '') ? placeholder ?? '' : labelOf(v))}</SelectValue>
      </SelectTrigger>
      <SelectContent side="bottom" align="start" sideOffset={4} alignItemWithTrigger={false}>
        {items.map((o) => (
          <SelectItem key={o.value || '__empty'} value={o.value === '' ? null : o.value} disabled={o.disabled}>
            {o.label ?? o.value}
          </SelectItem>
        ))}
      </SelectContent>
    </SelectRoot>
  );
}
