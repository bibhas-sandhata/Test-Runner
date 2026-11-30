import { useState } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { setShowEnglishEverywhere, translateTexts, useTranslationStore } from '@/lib/translate';

/**
 * Translates every visible text on the current page to English in one batch and switches
 * the page to show English; click again to go back to the originals.
 */
export default function TranslatePageButton({ texts, disabled }: { texts: string[]; disabled?: boolean }) {
  const { showEnglishEverywhere } = useTranslationStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function onClick() {
    if (showEnglishEverywhere) {
      setShowEnglishEverywhere(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await translateTexts(texts);
      setShowEnglishEverywhere(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="outline" onClick={() => void onClick()} disabled={disabled || busy || texts.length === 0} title={error || undefined}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Languages className="size-4" />}
      {busy ? 'Translating…' : showEnglishEverywhere ? 'Show original' : 'Translate page'}
    </Button>
  );
}
