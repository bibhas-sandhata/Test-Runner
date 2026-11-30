import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { notify } from '@/components/reusables/Toast';
import { cn } from '@/lib/utils';
import TooltipButton from '@/components/reusables/TooltipButton';

interface CopyButtonProps {
  text: string;
  ariaLabel?: string;
  iconSize?: string;
  className?: string;
}

export default function CopyButton({
  text,
  ariaLabel = 'Copy text',
  iconSize = 'size-3.5',
  className,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      notify.error('Could not copy text', error instanceof Error ? error : 'Clipboard access is unavailable.');
    }
  }

  return (
    <TooltipButton
      type="button"
      variant="ghost"
      size="icon"
      className={cn('size-7 shrink-0 text-muted-foreground', className)}
      aria-label={copied ? 'Copied' : ariaLabel}
      tooltip={copied ? 'Copied' : ariaLabel}
      onClick={() => void copy()}
    >
      {copied ? <Check className={cn(iconSize, 'text-[var(--success)]')} /> : <Copy className={iconSize} />}
    </TooltipButton>
  );
}
