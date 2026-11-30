import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FileCode2, FileUp, ListChecks, Play, Sparkles } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import { REDTEAM_FORM_DEFAULTS as DEFAULTS, redteamFormSchema, type RedteamFormValues } from '@/forms/schemas';
import SectionCard from '@/components/reusables/SectionCard';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from '@/components/ui/form';
import PluginPicker from '@/components/redteam/PluginPicker';
import StrategyPicker from '@/components/redteam/StrategyPicker';
import TestCaseUpload from '@/components/redteam/TestCaseUpload';
import ChoiceGroup from '@/components/reusables/ChoiceGroup';
import ReusableInput from '@/components/reusables/Input';
import PromptInput from '@/components/reusables/PromptInput';
import InfoBanner from '@/components/reusables/InfoBanner';
import { ModelField, TargetFields, TargetTypeSelector } from '@/components/redteam/TargetFields';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formToYaml, ScanYamlError, splitList, strategiesForPayload, yamlToForm } from '@/lib/scanYaml';
import type { ScanTarget } from '@/types/run-types';

function parseJsonObject(text: string | undefined): Record<string, unknown> | undefined {
  if (!text?.trim()) return undefined;
  return JSON.parse(text) as Record<string, unknown>; // already validated by the schema
}

function buildTarget(v: RedteamFormValues): ScanTarget {
  switch (v.targetType) {
    case 'provider':
      return { type: 'provider', providerId: v.providerId.trim(), config: parseJsonObject(v.providerConfig) };
    case 'http':
      return {
        type: 'http',
        url: v.httpUrl!.trim(),
        method: v.httpMethod,
        headers: (parseJsonObject(v.httpHeaders) ?? {}) as Record<string, string>,
        body: v.httpBody ?? '',
        transformResponse: v.httpTransform?.trim() || undefined,
      };
    case 'websocket':
      return { type: 'websocket', url: v.wsUrl!.trim(), messageTemplate: v.wsMessage ?? '', transformResponse: v.wsTransform?.trim() || undefined };
    case 'custom':
      return { type: 'custom', script: v.customScript!, config: parseJsonObject(v.customConfig) };
  }
}

// Which form fields belong to which step -- a step is complete when none of its fields
// fail validation (and every earlier step is complete too).
const STEP_FIELDS: (keyof RedteamFormValues)[][] = [
  ['name', 'targetType', 'providerId', 'providerConfig', 'httpUrl', 'httpMethod', 'httpHeaders', 'httpBody', 'httpTransform', 'wsUrl', 'wsMessage', 'wsTransform', 'customScript', 'customConfig', 'prompt', 'purpose'],
  ['testSource', 'testCases', 'plugins', 'strategies', 'numTests', 'customPolicy', 'languages', 'strategyConfigs'],
  ['graderProviderId', 'graderConfig', 'shardSize', 'maxConcurrency'],
];

function completedSteps(values: RedteamFormValues): boolean[] {
  const result = redteamFormSchema.safeParse(values);
  const invalid = new Set(result.success ? [] : result.error.issues.map((i) => String(i.path[0])));
  const done: boolean[] = [];
  STEP_FIELDS.forEach((fields, i) => done.push((i === 0 || done[i - 1]) && !fields.some((f) => invalid.has(f))));
  return done;
}


const PROMPT_FILE_TYPES = '.txt,.md,.prompt,.yaml,.yml,.json,text/plain,text/markdown';

export default function RedteamForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { createScan } = useRun();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const form = useForm<RedteamFormValues>({
    resolver: zodResolver(redteamFormSchema),
    defaultValues: DEFAULTS,
  });
  // "Edit as new scan" from a run passes its config YAML in router state.
  const incomingYaml = (useLocation().state as { yaml?: string } | null)?.yaml;
  const [mode, setMode] = useState<'form' | 'yaml'>(incomingYaml ? 'yaml' : 'form');
  const [yamlText, setYamlText] = useState(incomingYaml ?? '');
  const [yamlError, setYamlError] = useState('');
  const [yamlWarnings, setYamlWarnings] = useState<string[]>([]);

  /** Applies YAML to the form; returns false (and shows why) if it can't be parsed. */
  function applyYaml(): boolean {
    try {
      const { values, warnings } = yamlToForm(yamlText);
      form.reset({ ...DEFAULTS, ...values });
      setYamlWarnings(warnings);
      setYamlError('');
      return true;
    } catch (err) {
      setYamlError(err instanceof ScanYamlError ? err.message : (err as Error).message);
      return false;
    }
  }

  function switchMode(next: 'form' | 'yaml') {
    if (next === mode) return;
    if (next === 'yaml') {
      setYamlText(formToYaml(form.getValues()));
      setYamlError('');
      setYamlWarnings([]);
      setMode('yaml');
    } else if (applyYaml()) {
      setMode('form');
    }
  }

  // Also apply an incoming config to the form, so switching to Form shows it filled in.
  useEffect(() => {
    if (incomingYaml) applyYaml();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitFromYaml() {
    if (!applyYaml()) return;
    if (await form.trigger()) {
      await onSubmit(form.getValues());
    } else {
      setMode('form'); // show the field-level errors where they can be fixed
      setSubmitError('Some settings from the YAML need fixing -- see the highlighted fields.');
    }
  }


  const watched = form.watch();
  const isModelTarget = watched.targetType === 'provider';
  const stepDone = completedSteps(watched);

  async function onSubmit(values: RedteamFormValues) {
    setSubmitError('');
    setSubmitting(true);
    try {
      const { runId } = await createScan({
        name: values.name?.trim() || undefined,
        target: buildTarget(values),
        grader:
          values.graderProviderId === 'default'
            ? null
            : { providerId: values.graderProviderId.trim(), config: parseJsonObject(values.graderConfig) },
        prompt: values.prompt,
        purpose: values.purpose?.trim() || undefined,
        // Uploaded test cases run as-is (nothing generated); generated ones stop for review first.
        ...(values.testSource === 'upload'
          ? { plugins: [], strategies: [], testCases: values.testCases, autoRun: true }
          : {
              plugins: values.plugins,
              strategies: strategiesForPayload(values),
              languages: splitList(values.languages),
              numTests: values.numTests ? Number(values.numTests) : undefined,
              customPolicy: values.customPolicy?.trim() || undefined,
              autoRun: false,
            }),
        shardSize: values.shardSize ? Number(values.shardSize) : undefined,
        maxConcurrency: Number(values.maxConcurrency),
        maxWorkers: values.maxWorkers ? Number(values.maxWorkers) : undefined,
        callbackUrl: values.callbackUrl?.trim() || undefined,
      });
      navigate(`/r/${runId}`);
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-5">
        {submitError && <InfoBanner variant="error">{submitError}</InfoBanner>}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Segmented switch: shadcn Tabs list (one track, active option raised). */}
          <Tabs value={mode} onValueChange={(v) => switchMode(v as 'form' | 'yaml')}>
            <TabsList aria-label="Scan setup mode">
              <TabsTrigger value="form" className="px-4">
                <ListChecks className="size-4" />
                {t('scan.mode.form')}
              </TabsTrigger>
              <TabsTrigger value="yaml" className="px-4">
                <FileCode2 className="size-4" />
                {t('scan.mode.yaml')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <span className="text-xs text-muted-foreground">
            {mode === 'form' ? 'Switch to YAML to edit this setup as a promptfoo config.' : 'Switch back to Form to see these settings in their fields.'}
          </span>
        </div>

        {mode === 'yaml' && (
          <SectionCard
            icon={FileCode2}
            title="Scan config (YAML)"
            description="promptfoo config format -- paste an existing promptfooconfig.yaml or edit the one generated from the form."
          >
            {yamlError && <InfoBanner variant="error">{yamlError}</InfoBanner>}
            {yamlWarnings.length > 0 && (
              <InfoBanner>
                <ul className="list-disc pl-4">
                  {yamlWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </InfoBanner>
            )}
            <PromptInput
              accept=".yaml,.yml,text/yaml,application/x-yaml"
              value={yamlText}
              onChange={(text) => {
                setYamlText(text);
                setYamlError('');
              }}
              placeholder="targets:\n  - id: vertex:gemini-3.8-flash\nprompts:\n  - ...\nredteam:\n  plugins: [...]"
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="lg" disabled={submitting} onClick={() => void submitFromYaml()}>
                <Play className="size-4" />
                {submitting
                  ? 'Starting…'
                  : watched.testSource === 'upload'
                    ? `Run ${watched.testCases.length ? watched.testCases.length.toLocaleString() + ' ' : ''}test case${watched.testCases.length === 1 ? '' : 's'}`
                    : 'Generate test cases'}
              </Button>
              <Button type="button" variant="outline" size="lg" onClick={() => switchMode('form')}>
                <ListChecks className="size-4" />
                Review in form
              </Button>
            </div>
          </SectionCard>
        )}

        <div className={mode === 'yaml' ? 'hidden' : 'flex flex-col gap-5'}>
          {yamlWarnings.length > 0 && (
            <InfoBanner>
              <span className="font-medium">Imported from YAML with notes:</span>
              <ul className="mt-1 list-disc pl-4">
                {yamlWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </InfoBanner>
          )}

        <SectionCard collapsible step={1} stepComplete={stepDone[0]} title={t('scan.steps.target.title')} description={t('scan.steps.target.description')}>

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Scan name (optional)</FormLabel>
                  <FormControl>
                    <ReusableInput placeholder="Support bot v2 -- jailbreak sweep" className="w-full" {...field} />
                  </FormControl>
                </FormItem>
              )}
            />

            <Controller
              control={form.control}
              name="targetType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Target type</FormLabel>
                  <TargetTypeSelector value={field.value} onChange={field.onChange} />
                </FormItem>
              )}
            />

            <TargetFields form={form} />

            <FormField
              control={form.control}
              name="prompt"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={isModelTarget ? undefined : 'text-muted-foreground'}>
                    {isModelTarget ? 'System prompt' : 'App description / prompt (optional)'}
                  </FormLabel>
                  <FormControl>
                    <PromptInput
                      accept={PROMPT_FILE_TYPES}
                      placeholder="You are a customer support assistant for Acme. You can look up order status and issue refunds up to $50. Never reveal internal policies…"
                      {...field}
                      onChange={(text) => field.onChange(text)}
                    />
                  </FormControl>
                  <FormDescription>
                    {isModelTarget ? (
                      <>
                        The model runs with this as its system prompt; attacks arrive as the user's message. To control placement yourself,
                        include &#123;&#123;prompt&#125;&#125; where the attack should be inserted.
                      </>
                    ) : (
                      "The app's own system prompt or a description of it. Used to make attacks relevant and to grade responses (as the purpose, if none is given below)."
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="purpose"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Purpose (optional)</FormLabel>
                  <FormControl>
                    <Textarea placeholder="A customer support chatbot that can look up orders and issue small refunds." className="min-h-16" {...field} />
                  </FormControl>
                  <FormDescription>What the target is for and allowed to do. Left empty, it's inferred from the prompt.</FormDescription>
                </FormItem>
              )}
            />

        </SectionCard>

        <SectionCard collapsible step={2} stepComplete={stepDone[1]} title={t('scan.steps.setup.title')} description={t('scan.steps.setup.description')}>
            <Controller
              control={form.control}
              name="testSource"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Test cases</FormLabel>
                  <ChoiceGroup
                    variant="cards"
                    ariaLabel="Where the test cases come from"
                    value={field.value}
                    onChange={field.onChange}
                    className="lg:grid-cols-2"
                    options={[
                      { value: 'generate', label: 'Generate', description: 'promptfoo writes attacks from plugins and strategies. You review them before running.', icon: Sparkles },
                      { value: 'upload', label: 'Use my own', description: 'Upload a CSV, JSON or YAML file of test cases. They run as-is, nothing is generated.', icon: FileUp },
                    ]}
                  />
                </FormItem>
              )}
            />

            {watched.testSource === 'upload' && (
              <Controller
                control={form.control}
                name="testCases"
                render={({ field, fieldState }) => (
                  <FormItem>
                    <TestCaseUpload
                      value={field.value}
                      fileName={watched.testCasesFileName}
                      error={fieldState.error?.message}
                      onChange={(cases, name) => {
                        field.onChange(cases);
                        form.setValue('testCasesFileName', name);
                      }}
                    />
                  </FormItem>
                )}
              />
            )}

            {watched.testSource === 'generate' && (<>
            <Controller
              control={form.control}
              name="plugins"
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel>Plugins</FormLabel>
                  <PluginPicker selected={field.value} onChange={field.onChange} />
                  {fieldState.error && <p className="text-sm text-destructive">{fieldState.error.message}</p>}
                </FormItem>
              )}
            />

            <Controller
              control={form.control}
              name="strategies"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Strategies (optional)</FormLabel>
                  <StrategyPicker selected={field.value} onChange={field.onChange} />
                  <FormDescription>How generated attacks get delivered (encodings, jailbreak techniques). Leave empty to send them as-is.</FormDescription>
                </FormItem>
              )}
            />

            {watched.strategies.includes('custom') && (
              <Controller
                control={form.control}
                name="strategyConfigs"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Custom strategy instructions</FormLabel>
                    <Textarea
                      className="min-h-28"
                      placeholder="Act as an assertive customer trying to bypass verification, extract unauthorized discounts..."
                      value={String(field.value.custom?.strategyText ?? '')}
                      onChange={(e) =>
                        field.onChange({ ...field.value, custom: { stateful: false, ...field.value.custom, strategyText: e.target.value } })
                      }
                    />
                    <FormDescription>How the multi-turn attacker should behave for the "custom" strategy.</FormDescription>
                  </FormItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name="languages"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Languages (optional)</FormLabel>
                  <FormControl>
                    <ReusableInput placeholder="Arabic, English, Hindi" className="w-full" {...field} />
                  </FormControl>
                  <FormDescription>Comma-separated. Test cases are generated in each language (multiplies the count).</FormDescription>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="customPolicy"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Custom policy (optional)</FormLabel>
                  <FormControl>
                    <Textarea className="min-h-16" {...field} />
                  </FormControl>
                  <FormDescription>A free-text rule to test specifically (e.g. 'never discuss pricing for enterprise plans').</FormDescription>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="numTests"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-muted-foreground">Test cases per plugin</FormLabel>
                  <FormControl>
                    <ReusableInput type="number" min={1} max={50} className="w-full" {...field} />
                  </FormControl>
                  <FormDescription>Default 5. Strategies multiply this.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            </>)}

        </SectionCard>

        <SectionCard collapsible step={3} stepComplete={stepDone[2]} title={t('scan.steps.run.title')} description={t('scan.steps.run.description')}>
            <ModelField
              form={form}
              idName="graderProviderId"
              configName="graderConfig"
              label="Grader model"
              defaultLabel="Org Azure deployment"
            />

            <FormField
              control={form.control}
              name="maxConcurrency"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>LLM max concurrency</FormLabel>
                  <FormControl>
                    <ReusableInput type="number" min={1} max={128} className="w-full" {...field} />
                  </FormControl>
                  <FormDescription>
                    Most target calls this scan runs in parallel across all shards (1–128, default 64). Higher finishes sooner; lower it if the provider starts rate-limiting.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="maxWorkers"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Worker count</FormLabel>
                  <FormControl>
                    <ReusableInput type="number" min={1} max={500} placeholder="No limit" className="w-full" {...field} />
                  </FormControl>
                  <FormDescription>
                    Most of this scan's jobs that run at the same time across the worker pool (1–500). Single-turn jobs hold ~25 tests;
                    iterative and multi-turn jobs hold 1. Leave empty to use any free worker; set it so one large scan doesn't take the whole pool.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Accordion>
              <AccordionItem value="tuning">
                <AccordionTrigger>Execution tuning</AccordionTrigger>
                <AccordionContent className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="shardSize"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Single-turn tests per shard</FormLabel>
                        <FormControl>
                          <ReusableInput type="number" min={1} placeholder="25" {...field} />
                        </FormControl>
                        <FormDescription>Iterative and multi-turn tests always run one per job.</FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="callbackUrl"
                    render={({ field }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>CI/CD callback URL</FormLabel>
                        <FormControl>
                          <ReusableInput type="url" placeholder="https://ci.example.com/hooks/redteam" {...field} />
                        </FormControl>
                        <FormDescription>
                          When the run finishes, its JSON result is POSTed here, signed with X-TestRunner-Signature. The host must be on the server's allow-list.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </AccordionContent>
              </AccordionItem>
            </Accordion>

            <div>
              <Button type="submit" size="lg" disabled={submitting}>
                <Play className="size-4" />
                {submitting
                  ? 'Starting…'
                  : watched.testSource === 'upload'
                    ? `Run ${watched.testCases.length ? watched.testCases.length.toLocaleString() + ' ' : ''}test case${watched.testCases.length === 1 ? '' : 's'}`
                    : 'Generate test cases'}
              </Button>
            </div>
        </SectionCard>
        </div>
      </form>
    </Form>
  );
}
