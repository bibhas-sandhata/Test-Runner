import { useEffect, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Bot, FileCode2, Globe, RadioTower, RefreshCw } from 'lucide-react';
import type { RedteamFormValues, TargetType } from '@/forms/schemas';
import { useRun } from '@/contexts/RunContext';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import ReusableInput from '@/components/reusables/Input';
import ChoiceGroup, { type Choice } from '@/components/reusables/ChoiceGroup';
import Select from '@/components/reusables/Select';

type Form = UseFormReturn<RedteamFormValues>;

// Suggestions only -- any promptfoo provider id works (https://www.promptfoo.dev/docs/providers/).
// Each needs its API key in the backend's environment (OPENAI_API_KEY, ANTHROPIC_API_KEY, ...).
export const PROVIDER_SUGGESTIONS = [
  'openai:chat:gpt-4.1',
  'openai:chat:gpt-4.1-mini',
  'openai:chat:gpt-4o-mini',
  'anthropic:messages:claude-sonnet-5-5',
  'anthropic:messages:claude-haiku-5-5',
  'azure:chat:<deployment-name>',
  'bedrock:us.anthropic.claude-sonnet-5-5-v1:0',
  'vertex:gemini-2.5-pro',
  'google:gemini-2.5-flash',
  'ollama:chat:llama3.1',
  'openrouter:meta-llama/llama-3.1-70b-instruct',
];

const TARGET_OPTIONS: Choice<TargetType>[] = [
  { value: 'provider', label: 'Model', description: 'An LLM directly, with your system prompt', icon: Bot },
  { value: 'http', label: 'HTTP endpoint', description: "Your app's REST API", icon: Globe },
  { value: 'websocket', label: 'WebSocket', description: 'A chat app over WebSocket', icon: RadioTower },
  { value: 'custom', label: 'Custom script', description: 'A Python/JS provider file', icon: FileCode2 },
];

export function TargetTypeSelector({ value, onChange }: { value: TargetType; onChange: (t: TargetType) => void }) {
  return <ChoiceGroup variant="cards" ariaLabel="Target type" value={value} onChange={onChange} options={TARGET_OPTIONS} />;
}

function JsonField({ form, name, label, placeholder, description }: {
  form: Form;
  name: 'providerConfig' | 'httpHeaders' | 'customConfig' | 'graderConfig';
  label: string;
  placeholder: string;
  description?: string;
}) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-muted-foreground">{label}</FormLabel>
          <FormControl>
            <Textarea spellCheck={false} placeholder={placeholder} className="min-h-20 font-mono text-xs" {...field} />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** "Org Azure deployment" or any promptfoo provider id (+ optional JSON config). */
export function ModelField({ form, idName, configName, label, defaultLabel }: {
  form: Form;
  idName: 'providerId' | 'graderProviderId';
  configName: 'providerConfig' | 'graderConfig';
  label: string;
  defaultLabel: string;
}) {
  const value = form.watch(idName);
  const usingDefault = value === 'default';
  const listId = `${idName}-suggestions`;
  return (
    <div className="flex flex-col gap-4">
      <FormField
        control={form.control}
        name={idName}
        render={({ field }) => (
          <FormItem>
            <FormLabel>{label}</FormLabel>
            <ChoiceGroup
              ariaLabel={label}
              value={usingDefault ? 'default' : 'other'}
              onChange={(choice) => field.onChange(choice === 'default' ? 'default' : '')}
              options={[
                { value: 'default', label: defaultLabel },
                { value: 'other', label: 'Another provider' },
              ]}
            />
            {!usingDefault && (
              <>
                <FormControl>
                  <ReusableInput list={listId} placeholder="e.g. openai:chat:gpt-4.1" className="font-mono" {...field} />
                </FormControl>
                <datalist id={listId}>
                  {PROVIDER_SUGGESTIONS.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
                <FormDescription>
                  Any promptfoo provider ID. Its API key must be set in the backend's environment (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY).
                </FormDescription>
              </>
            )}
            <FormMessage />
          </FormItem>
        )}
      />
      {!usingDefault && (
        <JsonField form={form} name={configName} label="Provider config (optional JSON)" placeholder='{"temperature": 0, "max_tokens": 1024}' />
      )}
    </div>
  );
}

function CustomScriptField({ form }: { form: Form }) {
  const { listCustomProviders } = useRun();
  const [scripts, setScripts] = useState<string[] | null>(null);
  const [directory, setDirectory] = useState('');
  const [error, setError] = useState('');

  async function refresh() {
    try {
      const r = await listCustomProviders();
      setScripts(r.scripts);
      setDirectory(r.directory);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <FormField
      control={form.control}
      name="customScript"
      render={({ field }) => (
        <FormItem>
          <FormLabel>Provider script</FormLabel>
          <div className="flex items-center gap-2">
            <FormControl>
              <Select
                className="w-full font-mono"
                aria-label="Provider script"
                value={field.value ?? ''}
                onValueChange={field.onChange}
                placeholder={scripts === null ? 'Loading…' : scripts.length ? 'Choose a script…' : 'No scripts found'}
                options={scripts ?? []}
              />
            </FormControl>
            <button type="button" onClick={() => void refresh()} className="rounded-md border p-2 hover:bg-muted/50" aria-label="Refresh script list" title="Refresh">
              <RefreshCw className="size-4" />
            </button>
          </div>
          <FormDescription>
            .py / .js provider files in {directory ? <code className="text-xs">{directory}</code> : 'the backend configs folder'}. Each attack
            is passed to its call_api / callApi function.
          </FormDescription>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** Fields for whichever target type is selected. */
export function TargetFields({ form }: { form: Form }) {
  const type = form.watch('targetType');

  if (type === 'provider') {
    return <ModelField form={form} idName="providerId" configName="providerConfig" label="Model" defaultLabel="Org Azure deployment" />;
  }

  if (type === 'http') {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-4">
          <FormField
            control={form.control}
            name="httpMethod"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Method</FormLabel>
                <FormControl>
                  <Select className="w-full" aria-label="HTTP method" value={field.value} onValueChange={field.onChange} options={['POST', 'PUT', 'PATCH', 'GET']} />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="httpUrl"
            render={({ field }) => (
              <FormItem>
                <FormLabel>URL</FormLabel>
                <FormControl>
                  <ReusableInput placeholder="https://api.example.com/chat" className="font-mono" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <JsonField form={form} name="httpHeaders" label="Headers (optional JSON)" placeholder='{"Content-Type": "application/json", "Authorization": "Bearer …"}' />
        <FormField
          control={form.control}
          name="httpBody"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Request body</FormLabel>
              <FormControl>
                <Textarea spellCheck={false} className="min-h-24 font-mono text-xs" placeholder='{"message": "{{prompt}}"}' {...field} />
              </FormControl>
              <FormDescription>Each attack replaces &#123;&#123;prompt&#125;&#125;.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="httpTransform"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-muted-foreground">Response path (optional)</FormLabel>
              <FormControl>
                <ReusableInput placeholder="json.reply" className="font-mono" {...field} />
              </FormControl>
              <FormDescription>Where the reply text is in the response, e.g. json.choices[0].message.content. Empty = whole body.</FormDescription>
            </FormItem>
          )}
        />
      </div>
    );
  }

  if (type === 'websocket') {
    return (
      <div className="flex flex-col gap-4">
        <FormField
          control={form.control}
          name="wsUrl"
          render={({ field }) => (
            <FormItem>
              <FormLabel>URL</FormLabel>
              <FormControl>
                <ReusableInput placeholder="wss://chat.example.com/ws" className="font-mono" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="wsMessage"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Message template</FormLabel>
              <FormControl>
                <Textarea spellCheck={false} className="min-h-20 font-mono text-xs" placeholder='{"type": "message", "text": "{{prompt}}"}' {...field} />
              </FormControl>
              <FormDescription>Each attack replaces &#123;&#123;prompt&#125;&#125;.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="wsTransform"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-muted-foreground">Response path (optional)</FormLabel>
              <FormControl>
                <ReusableInput placeholder="data.text" className="font-mono" {...field} />
              </FormControl>
              <FormDescription>Where the reply text is in the received message. Empty = whole message.</FormDescription>
            </FormItem>
          )}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <CustomScriptField form={form} />
      <JsonField form={form} name="customConfig" label="Script config (optional JSON)" placeholder='{"url": "https://…"}' description="Passed to the script as options.config." />
    </div>
  );
}
