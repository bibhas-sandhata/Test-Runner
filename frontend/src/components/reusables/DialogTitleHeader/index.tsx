import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { X } from 'lucide-react';
import { DialogClose, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface DialogTitleHeaderProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
  showClose?: boolean;
  className?: string;
}

export default function DialogTitleHeader({
  title,
  description,
  icon: Icon,
  actions,
  showClose = false,
  className,
}: DialogTitleHeaderProps) {
  return (
    <DialogHeader className={cn('border-b pb-4 text-left', className)}>
      <div className="flex items-center gap-3">
        {Icon && (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription className="mt-1">{description}</DialogDescription>}
        </div>
        {actions}
        {showClose && (
          <Tooltip>
            <TooltipTrigger
              render={
                <DialogClose
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Close dialog"
                />
              }
            >
              <X className="size-4" />
            </TooltipTrigger>
            <TooltipContent>Close dialog</TooltipContent>
          </Tooltip>
        )}
      </div>
    </DialogHeader>
  );
}
