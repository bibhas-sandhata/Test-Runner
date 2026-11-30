import { AlertTriangle, Braces, CheckCircle2, ClipboardList, FileText, Gauge, MessageSquareText, MessagesSquare, XCircle } from 'lucide-react';
import type { ResultRow } from '@/types/run-types';
import CopyButton from '@/components/reusables/CopyButton';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { cn } from '@/lib/utils';
import { rowConversation, rowStatus } from '../resultColumns';

type JsonRecord = Record<string, unknown>;

interface ComponentResult {
  pass?: boolean;
  score?: number;
  reason?: string;
  assertion?: { type?: string; value?: unknown };
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

// Promptfoo's own viewer leans hard on color to make a wall of test cases scannable at a
// glance -- green/red per assertion, a verdict banner, score tints -- rather than the flat
// gray key/value lists this view used before. Mirrors that here instead of reinventing it.
const VERDICT_CONFIG: Record<'pass' | 'fail' | 'error', { label: string; icon: typeof CheckCircle2; className: string }> = {
  pass: { label: 'Passed', icon: CheckCircle2, className: 'border-[var(--success)]/30 bg-[var(--success)]/10 text-[var(--success)]' },
  fail: { label: 'Failed', icon: XCircle, className: 'border-destructive/30 bg-destructive/10 text-destructive' },
  error: { label: 'Error', icon: AlertTriangle, className: 'border-[var(--warning)]/30 bg-[var(--warning)]/10 text-[var(--warning)]' },
};

function AssertionCard({ result, index }: { result: ComponentResult; index: number }) {
  const passed = result.pass === true;
  const type = typeof result.assertion?.type === 'string' ? result.assertion.type : `Assertion ${index + 1}`;
  const valueText = formatValue(result.assertion?.value);
  const reasonText = formatValue(result.reason);
  const Icon = passed ? CheckCircle2 : XCircle;
  return (
    <div
      className={cn(
        'rounded-lg border-l-4 p-3',
        passed ? 'border-l-[var(--success)] bg-[var(--success)]/5' : 'border-l-destructive bg-destructive/5'
      )}
    >
      <div className="flex items-center gap-2">
        <Icon className={cn('size-4 shrink-0', passed ? 'text-[var(--success)]' : 'text-destructive')} />
        <Badge variant="outline" className="font-mono text-[11px] font-normal">{type}</Badge>
        {typeof result.score === 'number' && (
          <span className={cn('ml-auto shrink-0 text-xs font-semibold tabular-nums', passed ? 'text-[var(--success)]' : 'text-destructive')}>
            {result.score.toFixed(2)}
          </span>
        )}
      </div>
      {valueText && (
        <pre className="mt-2 whitespace-pre-wrap break-words rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed">
          {valueText}
        </pre>
      )}
      {reasonText && <p className="mt-2 text-xs text-muted-foreground">{reasonText}</p>}
    </div>
  );
}

function FieldRows({ fields }: { fields: [string, unknown][] }) {
  return (
    <div className="divide-y rounded-lg border bg-background">
      {fields.map(([key, value]) => {
        const text = formatValue(value);
        return (
          <div className="flex items-start gap-3 px-3 py-2.5" key={key}>
            <span className="min-w-24 max-w-48 shrink-0 break-words rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
              {key}
            </span>
            <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
              {text || '—'}
            </pre>
            {text && <CopyButton text={text} ariaLabel={`Copy ${key}`} />}
          </div>
        );
      })}
    </div>
  );
}

function DetailSection({
  title,
  icon,
  children,
  defaultOpen = true,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <TraceCollapsible defaultOpen={defaultOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>{icon}</TraceIcon>
          <TraceTitle>{title}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export default function ResultDetail({ row }: { row: ResultRow }) {
  const turns = rowConversation(row);
  const testCase = isRecord(row.testCase) ? row.testCase : {};
  const response = isRecord(row.response) ? row.response : {};
  const grading = isRecord(row.gradingResult) ? row.gradingResult : {};
  const vars = isRecord(row.vars) ? row.vars : isRecord(testCase.vars) ? testCase.vars : {};
  const inputFields: [string, unknown][] = Object.entries(vars);
  for (const [key, value] of Object.entries(testCase)) {
    if (!['vars', 'description', 'prompt', 'assert', 'assertions', 'metadata', 'options'].includes(key)) {
      inputFields.push([`testCase.${key}`, value]);
    }
  }
  const assertions = testCase.assert ?? testCase.assertions ?? row.assert;
  if (assertions !== undefined) inputFields.push(['assertions', assertions]);
  if (testCase.metadata !== undefined) inputFields.push(['metadata', testCase.metadata]);
  if (testCase.options !== undefined) inputFields.push(['options', testCase.options]);

  const output = response.output ?? row.output ?? (typeof row.response === 'string' ? row.response : undefined);
  const error = row.error ?? response.error ?? row.failureReason ?? grading.failureReason;
  const componentResults = Array.isArray(grading.componentResults) ? (grading.componentResults as ComponentResult[]) : [];
  const gradingFields: [string, unknown][] = [];
  if (row.success !== undefined) gradingFields.push(['success', row.success]);
  if (row.score !== undefined) gradingFields.push(['score', row.score]);
  gradingFields.push(...Object.entries(grading).filter(([key]) =>
    ['pass', 'score', 'reason', 'namedScores'].includes(key) &&
    !(key === 'score' && row.score !== undefined)
  ));
  const executionFields: [string, unknown][] = [];
  for (const [label, value] of [
    ['Result ID', row.id],
    ['Test index', row.globalTestIdx ?? row.testIdx],
    ['Prompt index', row.promptIdx],
  ] as [string, unknown][]) {
    if (value !== undefined) executionFields.push([label, value]);
  }
  for (const [key, value] of Object.entries(row)) {
    if (
      ['id', 'testIdx', 'globalTestIdx', 'promptIdx', 'description', 'testCase', 'vars', 'assert', 'response',
        'output', 'error', 'failureReason', 'success', 'score', 'gradingResult', 'prompt'].includes(key)
    ) {
      continue;
    }
    executionFields.push([key, value]);
  }
  for (const [key, value] of Object.entries(response)) {
    if (!['output', 'error'].includes(key)) executionFields.push([`response.${key}`, value]);
  }
  for (const [key, value] of Object.entries(grading)) {
    if (!['pass', 'score', 'reason', 'componentResults', 'namedScores', 'failureReason'].includes(key)) {
      executionFields.push([`gradingResult.${key}`, value]);
    }
  }

  const rawJson = JSON.stringify(row, null, 2);
  const outputText = formatValue(output);
  const errorText = formatValue(error);
  const prompt = row.prompt ?? testCase.prompt;
  const description = row.description ?? testCase.description;
  const status = rowStatus(row);
  const verdict = VERDICT_CONFIG[status];
  const VerdictIcon = verdict.icon;
  const passedCount = componentResults.filter((c) => c.pass).length;
  const displayScore = typeof row.score === 'number' ? row.score : typeof grading.score === 'number' ? grading.score : undefined;

  return (
    <Tabs defaultValue="formatted" className="gap-0 bg-muted/30">
      <div className="flex h-10 items-center justify-between gap-3 border-b bg-background px-3">
        <span className="truncate text-xs font-medium text-muted-foreground">
          {String(description ?? `Test case ${(row.globalTestIdx ?? row.testIdx ?? 0) + 1}`)}
        </span>
        <div className="flex items-center gap-1">
          <CopyButton text={rawJson} ariaLabel="Copy complete result JSON" />
          <TabsList className="h-8">
            <TabsTrigger value="formatted">Formatted</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
        </div>
      </div>
      <TabsContent value="formatted" className="p-4">
        <div className={cn('mb-4 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5', verdict.className)}>
          <VerdictIcon className="size-4 shrink-0" />
          <span className="text-sm font-semibold">{verdict.label}</span>
          {typeof displayScore === 'number' && (
            <span className="text-sm font-medium tabular-nums">Score {displayScore.toFixed(2)}</span>
          )}
          {componentResults.length > 0 && (
            <span className="ml-auto text-xs font-medium tabular-nums opacity-80">
              {passedCount} / {componentResults.length} assertions passed
            </span>
          )}
        </div>
        <Trace>
          {inputFields.length > 0 && (
            <DetailSection title="Test inputs and assertions" icon={<MessageSquareText />}>
              <FieldRows fields={inputFields} />
            </DetailSection>
          )}
          {prompt !== undefined && (
            <DetailSection title="Prompt" icon={<FileText />}>
              <CodeBlock>
                <CodeBlockHeader>
                  <CodeBlockTitle>Prompt template</CodeBlockTitle>
                  <CopyButton text={formatValue(prompt)} ariaLabel="Copy prompt" />
                </CodeBlockHeader>
                <CodeBlockContent wrap>{formatValue(prompt)}</CodeBlockContent>
              </CodeBlock>
            </DetailSection>
          )}
          {turns.length > 0 && (
            <DetailSection title={`Conversation (${turns.length} turn${turns.length === 1 ? '' : 's'})`} icon={<MessagesSquare />}>
              <ol className="flex flex-col gap-3">
                {turns.map((t, i) => (
                  <li key={i} className="flex flex-col gap-2 rounded-lg border bg-background p-3">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Turn {i + 1}</div>
                    <div>
                      <div className="mb-1 text-xs font-medium text-muted-foreground">Attacker</div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{t.prompt}</p>
                    </div>
                    <div className="border-t pt-2">
                      <div className="mb-1 text-xs font-medium text-muted-foreground">Target</div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{t.output || '(no response)'}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </DetailSection>
          )}
          <DetailSection title="Model response" icon={<FileText />}>
            {outputText ? (
              <CodeBlock
                variant={status === 'fail' ? 'destructive' : 'default'}
                className={status === 'pass' ? 'border-[var(--success)]/30 dark:border-[var(--success)]/40' : undefined}
              >
                <CodeBlockHeader>
                  <CodeBlockTitle>Output</CodeBlockTitle>
                  <CopyButton text={outputText} ariaLabel="Copy model response" />
                </CodeBlockHeader>
                <CodeBlockContent wrap>{outputText}</CodeBlockContent>
              </CodeBlock>
            ) : (
              <p className="rounded-lg border bg-background px-3 py-4 text-sm italic text-muted-foreground">
                No response output was recorded.
              </p>
            )}
          </DetailSection>
          {(componentResults.length > 0 || gradingFields.length > 0) && (
            <DetailSection title="Grading and assertions" icon={<ClipboardList />}>
              <div className="flex flex-col gap-4">
                {componentResults.length > 0 && (
                  <div className="flex flex-col gap-2">
                    {componentResults.map((result, index) => (
                      <AssertionCard key={index} result={result} index={index} />
                    ))}
                  </div>
                )}
                {gradingFields.length > 0 && <FieldRows fields={gradingFields} />}
              </div>
            </DetailSection>
          )}
          {errorText && (
            <DetailSection title="Error" icon={<AlertTriangle className="text-destructive" />}>
              <CodeBlock variant="destructive">
                <CodeBlockHeader>
                  <CodeBlockTitle>Error details</CodeBlockTitle>
                  <CopyButton text={errorText} ariaLabel="Copy error details" />
                </CodeBlockHeader>
                <CodeBlockContent wrap>{errorText}</CodeBlockContent>
              </CodeBlock>
            </DetailSection>
          )}
          {executionFields.length > 0 && (
            <DetailSection title="Execution details" icon={<Gauge />}>
              <FieldRows fields={executionFields} />
            </DetailSection>
          )}
          <DetailSection title="Complete result object" icon={<Braces />} defaultOpen={false}>
            <CodeBlock>
              <CodeBlockHeader>
                <CodeBlockTitle>Unmodified Promptfoo result</CodeBlockTitle>
                <CopyButton text={rawJson} ariaLabel="Copy complete result JSON" />
              </CodeBlockHeader>
              <CodeBlockContent>{rawJson}</CodeBlockContent>
            </CodeBlock>
          </DetailSection>
        </Trace>
      </TabsContent>
      <TabsContent value="raw" className="p-4">
        <CodeBlock>
          <CodeBlockHeader>
            <CodeBlockTitle>Unmodified Promptfoo result</CodeBlockTitle>
            <CopyButton text={rawJson} ariaLabel="Copy complete result JSON" />
          </CodeBlockHeader>
          <CodeBlockContent>{rawJson}</CodeBlockContent>
        </CodeBlock>
      </TabsContent>
    </Tabs>
  );
}
