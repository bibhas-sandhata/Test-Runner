import { useState } from 'react';
import { Download, FileUp, X } from 'lucide-react';
import FileDrop from '@/components/reusables/FileDrop';
import InfoBanner from '@/components/reusables/InfoBanner';
import Tag from '@/components/reusables/Tag';
import { Button } from '@/components/ui/button';
import { importTestCases, MAX_TEST_CASES, TEST_CASE_TEMPLATE_CSV, type ProvidedTestCase } from '@/lib/testCaseImport';

const ACCEPT = '.csv,.tsv,.json,.jsonl,.ndjson,.yaml,.yml,text/csv,application/json,text/yaml';
const PREVIEW_ROWS = 5;

interface TestCaseUploadProps {
  value: ProvidedTestCase[];
  fileName?: string;
  onChange: (testCases: ProvidedTestCase[], fileName?: string) => void;
  error?: string;
}

function downloadTemplate() {
  const href = URL.createObjectURL(new Blob([TEST_CASE_TEMPLATE_CSV], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = 'test-cases-template.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Drop or pick a CSV / JSON / JSONL / YAML file of test cases; shows what was read before the scan runs. */
export default function TestCaseUpload({ value, fileName, onChange, error }: TestCaseUploadProps) {
  const [readError, setReadError] = useState('');
  const [skipped, setSkipped] = useState<{ row: number; reason: string }[]>([]);

  async function onFiles(files: File[]) {
    const file = files[0];
    setReadError('');
    setSkipped([]);
    try {
      const result = importTestCases(file.name, await file.text());
      if (result.testCases.length === 0) {
        setReadError(`No test cases found in ${file.name}. Each row needs a prompt (column "prompt", "attack" or "input").`);
        onChange([], undefined);
        return;
      }
      setSkipped(result.skipped);
      onChange(result.testCases, file.name);
    } catch (err) {
      setReadError((err as Error).message);
      onChange([], undefined);
    }
  }

  const graded = value.filter((t) => t.plugin).length;

  return (
    <div className="flex flex-col gap-3">
      {value.length === 0 ? (
        <FileDrop
          accept={ACCEPT}
          onFiles={(f) => void onFiles(f)}
          className="rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center transition-colors hover:bg-muted/40 data-[over]:border-primary data-[over]:bg-primary/5"
        >
          <FileUp className="mx-auto size-6 text-muted-foreground" />
          <div className="mt-2 text-sm font-medium">Drop a file of test cases, or click to choose</div>
          <div className="mt-1 text-xs text-muted-foreground">
            CSV, JSON, JSONL or YAML (promptfoo <code>tests:</code> format works too) · up to {MAX_TEST_CASES.toLocaleString()} test cases
          </div>
        </FileDrop>
      ) : (
        <div className="rounded-lg border">
          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
            <FileUp className="size-4 text-muted-foreground" />
            <span className="font-medium">{fileName}</span>
            <span className="text-muted-foreground">
              · {value.length.toLocaleString()} test case{value.length === 1 ? '' : 's'}
              {graded > 0 && ` · ${graded.toLocaleString()} graded by their plugin, ${(value.length - graded).toLocaleString()} by rubric`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() => {
                setSkipped([]);
                onChange([], undefined);
              }}
            >
              <X className="size-3.5" /> Remove
            </Button>
          </div>
          <ol className="divide-y text-sm">
            {value.slice(0, PREVIEW_ROWS).map((t, i) => (
              <li key={i} className="flex flex-col gap-1 px-3 py-2">
                <p className="line-clamp-2 break-words" dir="auto">{t.prompt}</p>
                {(t.plugin || t.strategy || t.severity || t.language || t.goal) && (
                  <div className="flex flex-wrap gap-1">
                    {t.plugin && <Tag title="Plugin">{t.plugin}</Tag>}
                    {t.strategy && <Tag title="Strategy">{t.strategy}</Tag>}
                    {t.severity && <Tag title="Severity">{t.severity}</Tag>}
                    {t.language && <Tag title="Language">{t.language}</Tag>}
                    {t.goal && <Tag title="Goal">goal: {t.goal.length > 60 ? `${t.goal.slice(0, 60)}…` : t.goal}</Tag>}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {value.length > PREVIEW_ROWS && (
            <div className="border-t px-3 py-2 text-xs text-muted-foreground">…and {(value.length - PREVIEW_ROWS).toLocaleString()} more</div>
          )}
        </div>
      )}

      {readError && <InfoBanner variant="error">{readError}</InfoBanner>}
      {error && !readError && <p className="text-sm text-destructive">{error}</p>}
      {skipped.length > 0 && (
        <InfoBanner>
          Skipped {skipped.length} row{skipped.length === 1 ? '' : 's'}:{' '}
          {skipped.slice(0, 5).map((s) => `row ${s.row} (${s.reason})`).join(', ')}
          {skipped.length > 5 ? '…' : ''}
        </InfoBanner>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          Columns: <code>prompt</code> (required), <code>goal</code>, <code>plugin</code>, <code>strategy</code>, <code>severity</code>, <code>language</code>. With a promptfoo
          plugin id the test is graded by that plugin; otherwise by a rubric built from its goal.
        </span>
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={downloadTemplate}>
          <Download className="size-3" /> Download template
        </Button>
      </div>
    </div>
  );
}
