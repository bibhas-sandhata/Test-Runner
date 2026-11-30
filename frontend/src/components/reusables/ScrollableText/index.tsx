import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const HEIGHTS = {
  sm: 'max-h-24', // ~4 lines: reasons, previews
  md: 'max-h-48', // ~8 lines
  lg: 'max-h-72', // ~12 lines: attacks, outputs
} as const;

interface ScrollableTextProps {
  children: ReactNode;
  /** Height cap before the block scrolls. */
  size?: keyof typeof HEIGHTS;
  as?: 'div' | 'p' | 'code';
  className?: string;
  title?: string;
}

/**
 * Long text that keeps its full content: preserves line breaks, wraps long words, and
 * scrolls inside its own box past a height cap instead of being clipped with "…".
 * Keyboard-focusable so the overflow can be scrolled without a mouse.
 */
export default function ScrollableText({ children, size = 'lg', as: Tag = 'div', className, title }: ScrollableTextProps) {
  return (
    <Tag
      tabIndex={0}
      title={title}
      className={cn(
        'block overflow-y-auto whitespace-pre-wrap break-words pr-1 [scrollbar-width:thin] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
        HEIGHTS[size],
        className
      )}
    >
      {children}
    </Tag>
  );
}
