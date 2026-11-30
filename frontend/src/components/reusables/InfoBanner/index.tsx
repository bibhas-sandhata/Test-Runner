import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle, type LucideIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';
import TooltipButton from '@/components/reusables/TooltipButton';

export type InfoBannerVariant = 'info' | 'warning' | 'success' | 'error';

interface InfoBannerProps {
  children: ReactNode;
  variant?: InfoBannerVariant;
  icon?: LucideIcon;
  onClose?: () => void;
  className?: string;
}

const VARIANTS: Record<InfoBannerVariant, { icon: LucideIcon; className: string }> = {
  info: { icon: Info, className: 'border-border bg-accent text-foreground' },
  warning: { icon: AlertTriangle, className: 'border-amber-500/30 bg-amber-500/5 text-amber-800 dark:text-amber-300' },
  success: { icon: CheckCircle2, className: 'border-emerald-500/30 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300' },
  error: { icon: XCircle, className: 'border-destructive/30 bg-destructive/5 text-destructive' },
};

export default function InfoBanner({
  children,
  variant = 'info',
  icon: Icon,
  onClose,
  className,
}: InfoBannerProps) {
  const config = VARIANTS[variant];
  const BannerIcon = Icon ?? config.icon;

  return (
    <Alert className={cn('items-start gap-2.5 px-3 py-2.5', config.className, className)}>
      <BannerIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <AlertDescription className="min-w-0 flex-1 text-sm text-current">{children}</AlertDescription>
      {onClose && (
        <TooltipButton
          type="button"
          onClick={onClose}
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-current/70 hover:text-current"
          aria-label="Dismiss message"
          tooltip="Dismiss message"
        >
          <X className="size-4" />
        </TooltipButton>
      )}
    </Alert>
  );
}
