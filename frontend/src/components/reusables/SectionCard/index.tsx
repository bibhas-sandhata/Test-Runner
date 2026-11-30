import { useId, useState, type ReactNode } from 'react';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface SectionCardProps {
  title: ReactNode;
  description?: ReactNode;
  /** Small icon before the title. */
  icon?: LucideIcon;
  /** Numbered step badge before the title (wizard-style forms). Takes precedence over icon. */
  step?: number;
  /** Shows a check in place of the step number once the step is done. */
  stepComplete?: boolean;
  /** Right side of the header: buttons, badges. */
  actions?: ReactNode;
  /** Full-width row under the title: filters, search, tabs. */
  toolbar?: ReactNode;
  /** No content padding -- for tables/lists that run edge to edge. */
  flush?: boolean;
  /** Adds a chevron to collapse/expand the body. */
  collapsible?: boolean;
  /** Initial state when collapsible (uncontrolled). */
  defaultOpen?: boolean;
  className?: string;
  contentClassName?: string;
  children?: ReactNode;
}

/** The app's one titled card: header (title, description, actions, toolbar) + body. */
export default function SectionCard({
  title,
  description,
  icon: Icon,
  step,
  stepComplete = false,
  actions,
  toolbar,
  flush = false,
  collapsible = false,
  defaultOpen = true,
  className,
  contentClassName,
  children,
}: SectionCardProps) {
  const hasLead = step !== undefined || Icon;
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const expanded = !collapsible || open;
  const hasBody = children !== undefined;
  return (
    <Card className={cn('gap-0 overflow-hidden py-0', className)}>
      <CardHeader className={cn('gap-3 py-4', expanded && hasBody && 'border-b')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {step !== undefined ? (
              <span
                className={cn(
                  'mt-px flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors',
                  // Outlined while pending; filled with a check once the step is done.
                  stepComplete ? 'border-primary bg-primary text-primary-foreground' : 'border-foreground/40 bg-transparent text-foreground'
                )}
                aria-label={stepComplete ? `Step ${step}, complete` : `Step ${step}`}
              >
                {stepComplete ? <Check className="size-3.5" strokeWidth={3} aria-hidden="true" /> : step}
              </span>
            ) : (
              Icon && <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <CardTitle className="text-base">{title}</CardTitle>
              {description && <div className={cn('mt-1 text-sm text-muted-foreground', !hasLead && 'mt-1')}>{description}</div>}
            </div>
          </div>
          {(actions || (collapsible && hasBody)) && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {actions}
              {collapsible && hasBody && (
                <button
                  type="button"
                  onClick={() => setOpen((v) => !v)}
                  aria-expanded={open}
                  aria-controls={bodyId}
                  aria-label={open ? 'Collapse section' : 'Expand section'}
                  title={open ? 'Collapse' : 'Expand'}
                  className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                >
                  <ChevronDown className={cn('size-4 transition-transform duration-200', !open && '-rotate-90')} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        {expanded && toolbar}
      </CardHeader>
      {hasBody && (
        // Collapsed content stays mounted (hidden), so form fields keep their state.
        <CardContent
          id={bodyId}
          hidden={!expanded}
          className={cn(flush ? 'p-0' : 'flex flex-col gap-6 py-5', !expanded && 'hidden', contentClassName)}
        >
          {children}
        </CardContent>
      )}
    </Card>
  );
}
