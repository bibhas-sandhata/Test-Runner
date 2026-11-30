import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { PluginCatalogEntry } from '@/types/catalog-types';
import { PRESETS } from '@/data/redteamCatalog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import ReusableInput from '@/components/reusables/Input';
import { Skeleton } from '@/components/ui/skeleton';
import InfoBanner from '@/components/reusables/InfoBanner';

interface PluginPickerProps {
  selected: string[];
  onChange: (next: string[]) => void;
}

// Presets are curated shorthand (each one id expands to many plugins server-side); the
// individual-plugin list below is the real, dynamic promptfoo catalog (150+ ids, fetched
// once from the backend) -- too many for a hand-grouped accordion, so it's a flat,
// searchable list instead.
export default function PluginPicker({ selected, onChange }: PluginPickerProps) {
  const { listPlugins } = useRun();
  const [plugins, setPlugins] = useState<PluginCatalogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    listPlugins()
      .then((entries) => active && setPlugins(entries))
      .catch((err) => active && setError((err as Error).message));
    return () => {
      active = false;
    };
  }, [listPlugins]);

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((p) => p !== id) : [...selected, id]);
  }

  const filtered = useMemo(() => {
    if (!plugins) return [];
    const q = search.trim().toLowerCase();
    if (!q) return plugins;
    return plugins.filter((p) => p.id.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q));
  }, [plugins, search]);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="mb-2 text-sm font-medium">Presets (each enables a whole framework-mapped set of plugins)</div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <Button
              key={p.id}
              type="button"
              size="sm"
              variant={selected.includes(p.id) ? 'default' : 'outline'}
              onClick={() => toggle(p.id)}
              title={p.description}
            >
              {p.label}
            </Button>
          ))}
        </div>
      </div>

      {error ? (
        <InfoBanner variant="error">{error}</InfoBanner>
      ) : !plugins ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 rounded-lg" />)}
        </div>
      ) : (
        <div className="rounded-lg border">
          <div className="border-b p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <ReusableInput
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={`Search ${plugins.length} plugins…`}
                aria-label="Search individual plugins"
                className="pl-9"
              />
            </div>
          </div>
          <div className="grid max-h-80 grid-cols-1 gap-x-6 gap-y-3 overflow-y-auto p-4 sm:grid-cols-2">
            {filtered.length === 0 ? (
              <p className="col-span-full py-4 text-center text-sm text-muted-foreground">No plugins match this search.</p>
            ) : (
              filtered.map((item) => (
                <label key={item.id} className="flex items-start gap-2.5 text-sm">
                  <Checkbox checked={selected.includes(item.id)} onCheckedChange={() => toggle(item.id)} className="mt-0.5" />
                  <span className="min-w-0">
                    <span className="font-medium">{item.id}</span>
                    {item.description && <div className="text-xs text-muted-foreground">{item.description}</div>}
                  </span>
                </label>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
