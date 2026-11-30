import { forwardRef, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { FileText, Upload, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface PromptInputProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  name?: string;
  placeholder?: string;
  accept?: string;
  className?: string;
  'aria-invalid'?: boolean;
}

/**
 * One area for the prompt: type or paste into it, drop a file anywhere on it, or click
 * "Upload file". A loaded file replaces the text (which stays editable afterwards).
 */
const PromptInput = forwardRef<HTMLTextAreaElement, PromptInputProps>(function PromptInput(
  { value, onChange, onBlur, name, placeholder, accept, className, ...rest },
  ref
) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState('');
  const [readError, setReadError] = useState('');

  async function load(file: File | undefined) {
    if (!file) return;
    try {
      onChange(await file.text());
      setFileName(file.name);
      setReadError('');
    } catch {
      setReadError(`Couldn't read ${file.name}`);
    }
  }

  function hasFiles(e: DragEvent) {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files');
  }

  const chars = value.length;

  return (
    <div
      className={cn(
        'relative flex flex-col overflow-hidden rounded-lg border bg-background transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20',
        dragging && 'border-primary border-dashed bg-accent/40',
        rest['aria-invalid'] && 'border-destructive',
        className
      )}
      onDragEnter={(e) => hasFiles(e) && setDragging(true)}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return; // plain text drops fall through to the textarea
        e.preventDefault();
        setDragging(false);
        void load(e.dataTransfer.files[0]);
      }}
    >
      <textarea
        ref={ref}
        name={name}
        value={value}
        onBlur={onBlur}
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={rest['aria-invalid']}
        spellCheck={false}
        className="min-h-80 max-h-[70vh] w-full resize-y bg-transparent px-3.5 py-3 font-mono text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
      />

      {dragging && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/70">
          <div className="flex items-center gap-2 rounded-md border border-dashed border-primary bg-background px-4 py-2 text-sm font-medium">
            <Upload className="size-4" /> Drop to load the file
          </div>
        </div>
      )}

      {/* The whole bar is the upload zone: click (or Enter/Space) anywhere on it to pick a
          file; dropping a file anywhere on the component also loads it. */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Upload a prompt file"
        onClick={() => fileInput.current?.click()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          fileInput.current?.click();
        }}
        className="group/upload flex cursor-pointer items-center justify-between gap-3 border-t border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground transition-colors outline-none hover:bg-muted focus-visible:bg-muted"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Upload className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
          {fileName ? (
            <span className="inline-flex min-w-0 items-center gap-1 rounded bg-background px-1.5 py-0.5 ring-1 ring-border">
              <FileText className="size-3 shrink-0" />
              <span className="truncate">{fileName}</span>
              <button
                type="button"
                aria-label="Remove file"
                title="Remove file and clear the prompt"
                className="hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation(); // don't also open the picker
                  setFileName('');
                  setReadError('');
                  onChange(''); // the file's text goes with it
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <X className="size-3" />
              </button>
            </span>
          ) : null}
          <span className="truncate">
            <span className="font-medium text-foreground group-hover/upload:underline">Click to upload</span> or drag a file anywhere here
            {fileName ? ' to replace it' : ''}
          </span>
          {readError && <span className="text-destructive">{readError}</span>}
        </div>
        {chars > 0 && <span className="shrink-0 tabular-nums">{chars.toLocaleString()} chars</span>}
      </div>

      <input
        ref={fileInput}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          void load(e.currentTarget.files?.[0]);
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
});

export default PromptInput;
