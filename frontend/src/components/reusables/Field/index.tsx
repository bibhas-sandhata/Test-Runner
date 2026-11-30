import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Label } from '@/components/ui/label';
import InfoTooltip from '@/components/reusables/InfoTooltip';
import { cn } from '@/lib/utils';

interface FieldProps {
  label: string;
  id?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string;
  action?: ReactNode;
  tooltip?: ReactNode;
  children: ReactNode;
  className?: string;
}

export default function Field({
  label,
  id,
  required = false,
  hint,
  error,
  action,
  tooltip,
  children,
  className,
}: FieldProps) {
  return (
    <div className={cn('space-y-2', className)}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5">
          <Label htmlFor={id} className="text-sm">
            {label}
            {required && <span className="ml-1 text-destructive" aria-hidden="true">*</span>}
          </Label>
          {tooltip && <InfoTooltip content={tooltip} />}
        </span>
        {action}
      </div>
      {hint && <p className="text-xs leading-snug text-muted-foreground">{hint}</p>}
      {children}
      {error && (
        <p className="flex items-center gap-1 text-xs text-destructive" role="alert">
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}
