import { useEffect, useState } from 'react';
import { useRun } from '@/contexts/RunContext';
import type { StrategyCatalogEntry } from '@/types/catalog-types';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import InfoBanner from '@/components/reusables/InfoBanner';

interface StrategyPickerProps {
  selected: string[];
  onChange: (next: string[]) => void;
}

export default function StrategyPicker({ selected, onChange }: StrategyPickerProps) {
  const { listStrategies } = useRun();
  const [strategies, setStrategies] = useState<StrategyCatalogEntry[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    listStrategies()
      .then((entries) => active && setStrategies(entries))
      .catch((err) => active && setError((err as Error).message));
    return () => {
      active = false;
    };
  }, [listStrategies]);

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  }

  if (error) return <InfoBanner variant="error">{error}</InfoBanner>;

  if (!strategies) {
    return (
      <div className="grid grid-cols-1 gap-3 rounded-lg border p-4 sm:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-5 rounded" />)}
      </div>
    );
  }

  return (
    <div className="rounded-lg border p-4">
      <div className="grid max-h-80 grid-cols-1 gap-x-6 gap-y-3 overflow-y-auto sm:grid-cols-2">
        {strategies.map((item) => (
          <label key={item.id} className="flex items-start gap-2.5 text-sm">
            <Checkbox checked={selected.includes(item.id)} onCheckedChange={() => toggle(item.id)} className="mt-0.5" />
            <span className="min-w-0">
              <span className="font-medium">{item.id}</span>
              {item.description && <div className="text-xs text-muted-foreground">{item.description}</div>}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
