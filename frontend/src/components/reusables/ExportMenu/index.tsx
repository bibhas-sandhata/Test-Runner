import { useState } from 'react';
import { ChevronDown, Download, FileJson, FileSpreadsheet, FileText, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { notify } from '@/components/reusables/Toast';
import { track } from '@/lib/topLoader';

export type ExportFormat = 'pdf' | 'xlsx' | 'csv' | 'json';

const FORMATS: { format: ExportFormat; label: string; about: string; what: string; icon: typeof FileText }[] = [
  {
    format: 'pdf',
    label: 'PDF',
    what: 'PDF report',
    icon: FileText,
    about: 'A printable report: run details, pass rate, then each test with its attack, output and grader reason.',
  },
  {
    format: 'xlsx',
    label: 'Excel (.xlsx)',
    what: 'Excel workbook',
    icon: FileSpreadsheet,
    about: 'A workbook with separate sheets for run details, all tests, failed, passed, by plugin and configuration. Every sheet has filters.',
  },
  {
    format: 'csv',
    label: 'CSV',
    what: 'CSV file',
    icon: Table2,
    about: 'One flat table of every test, as comma-separated text for importing into other tools.',
  },
  {
    format: 'json',
    label: 'JSON',
    what: 'JSON file',
    icon: FileJson,
    about: 'The full results with all metadata, for scripts and other programs.',
  },
];

interface ExportMenuProps {
  /** Builds the server download URL for a format (the server streams the file as an attachment). */
  buildUrl: (format: ExportFormat) => string;
  /** Shown at the top of the menu, e.g. "Exports the 12 results matching your filters". */
  note?: string;
  disabled?: boolean;
}

function fileName(header: string | null, fallback: string): string {
  const m = header?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1]) : fallback;
}

/**
 * "Export" with a menu of formats, each with a short description. The file is fetched first and
 * then handed to the browser as a download, so a server error shows as a toast instead of an
 * error page.
 */
export default function ExportMenu({ buildUrl, note, disabled }: ExportMenuProps) {
  const [busy, setBusy] = useState(false);

  async function download(f: (typeof FORMATS)[number]) {
    if (busy) return;
    setBusy(true);
    const progress = notify.progress(`Preparing the ${f.what}…`);
    try {
      const res = await track(fetch(buildUrl(f.format)));
      if (!res.ok) {
        let message = `Couldn't prepare the ${f.what} (${res.status}).`;
        try {
          const body = await res.json();
          message = body.message ?? body.error ?? message;
        } catch {
          /* not JSON */
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = fileName(res.headers.get('Content-Disposition'), `export.${f.format}`);
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30_000);
      notify.done(progress, `${f.what} downloaded`);
    } catch (e) {
      notify.fail(progress, 'Export failed', e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" disabled={disabled || busy} />}>
        <Download className="size-4" />
        {busy ? 'Preparing…' : 'Export'}
        <ChevronDown className="size-3.5 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-1.5">
        {/* Base UI requires labels to live inside a group. */}
        <DropdownMenuGroup>
          {note && (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{note}</DropdownMenuLabel>
              <DropdownMenuSeparator />
            </>
          )}
          {FORMATS.map((f) => (
            <DropdownMenuItem key={f.format} onClick={() => void download(f)} className="items-start gap-2.5 px-2.5 py-2">
              <f.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{f.label}</span>
                <span className="mt-0.5 text-xs leading-snug text-muted-foreground">{f.about}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
