import type { ComponentProps, ReactNode } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface CodeTextareaProps extends ComponentProps<typeof Textarea> {
  wrapperClassName?: string;
  footer?: ReactNode;
}

export default function CodeTextarea({ className, wrapperClassName, footer, ...props }: CodeTextareaProps) {
  return (
    <div className={cn('overflow-hidden rounded-md border bg-muted/40', wrapperClassName)}>
      <Textarea
        {...props}
        className={cn('resize-y border-0 font-mono text-sm shadow-none focus-visible:ring-0', className)}
      />
      {footer}
    </div>
  );
}
