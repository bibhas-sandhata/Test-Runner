import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface FileDropProps {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  className?: string;
  onFiles: (files: File[]) => void;
  children: ReactNode;
}

// A file picker that's also a drag-and-drop target: wraps a trigger (children) around a
// hidden file input, so clicking or dropping both work the same way. Purely behavioral --
// visual styling (including the data-over/data-disabled hover states) is the caller's via
// `className`, so it composes with whatever Tailwind classes the dropzone box itself needs.
export default function FileDrop({ accept, multiple = false, disabled = false, className, onFiles, children }: FileDropProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  function take(list: FileList | null | undefined) {
    if (!list || !list.length || disabled) return;
    onFiles(multiple ? Array.from(list) : [list[0]]);
  }

  return (
    <label
      data-over={over || undefined}
      data-disabled={disabled || undefined}
      className={cn('block cursor-pointer', disabled && 'cursor-not-allowed', className)}
      onDragOver={(e: DragEvent) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer?.files);
      }}
    >
      {children}
      <input
        ref={inputRef}
        type="file"
        className="sr-only"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={(e) => {
          take(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />
    </label>
  );
}
