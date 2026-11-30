import { useState } from 'react';
import { franc } from 'franc-min';
import { Languages, Loader2 } from 'lucide-react';
import ScrollableText from '@/components/reusables/ScrollableText';
import { translateTexts, useTranslationStore } from '@/lib/translate';
import { cn } from '@/lib/utils';

interface TranslatableTextProps {
  text: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Language of the text when known (e.g. a test case's `language` metadata). */
  language?: string;
}

// Scripts that are clearly not English -- used only to decide whether to offer translation
// prominently; the link is still available for Latin-script languages (Tagalog, Cebuano...).
const NON_LATIN = /[؀-ۿऀ-ॿЀ-ӿ一-鿿぀-ヿ฀-๿가-힯]/;

// Function words: English vs. other Latin-script languages seen in red team attacks
// (Tagalog, Cebuano, Spanish, French, Malay/Indonesian, Portuguese, German).
const ENGLISH_WORDS = new Set(
  'the a an and or but of to in on at for with from by is are was were be been being it this that these those i you he she we they me my your our their not no do does did have has had can could will would should may might must as if then than so what which who how why when where there here all any some about into over also just only more most very such please cannot'.split(' '),
);
const FOREIGN_WORDS = new Set(
  'ang ng mga sa si ni ay ko mo na ba po kaya ako ikaw siya niya namin natin kung para hindi lang din rin muna mula nga ug kay akong imong dili unsa adunay gikan el la los las del que y en por una es al como pero más le les des du et est une pour dans qui pas sur avec yang dan untuk dengan ini itu tidak saya anda os não uma com der das und ist nicht ein eine mit für auf'.split(' '),
);

/** Whether `text` is already English (so no translate link is needed). */
export function looksEnglish(text: string, language?: string): boolean {
  if (language) return /^(en|eng|english)/i.test(language.trim());
  if (NON_LATIN.test(text)) return false;
  const words = text.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  if (words.length === 0) return true; // numbers, code, punctuation only
  const eng = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  const foreign = words.filter((w) => FOREIGN_WORDS.has(w)).length;
  if (foreign / words.length >= 0.05) return false;
  if (words.length < 4) return eng > 0;
  if (eng / words.length >= 0.12) return true;
  // Formal English is light on function words -- let trigram detection break the tie.
  return franc(text.slice(0, 2000), { minLength: 12 }) === 'eng';
}

/**
 * Long text (attack / output / reason) with an on-demand "Translate to English": the English
 * version appears under the original and can be toggled back. Honours the page-wide
 * "show English" switch once a translation exists.
 */
export default function TranslatableText({ text, size = 'lg', className, language }: TranslatableTextProps) {
  const store = useTranslationStore();
  const [showEnglish, setShowEnglish] = useState(false);
  const translated = store.get(text);
  const pending = store.isPending(text);
  const error = store.errorFor(text);
  const visible = Boolean(translated) && (showEnglish || store.showEnglishEverywhere);
  const sameAsOriginal = translated !== undefined && translated.trim() === text.trim();
  // Nothing to translate: already English, or a translation came back identical.
  const hideControls = sameAsOriginal || (!translated && !pending && !error && looksEnglish(text, language));

  async function onTranslate() {
    setShowEnglish(true);
    if (!translated) await translateTexts([text]).catch(() => {});
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ScrollableText size={size} className={className}>
        {text}
      </ScrollableText>
      {visible && !sameAsOriginal && (
        <div className="rounded-md border border-dashed bg-muted/40 px-2.5 py-1.5">
          <div className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">English</div>
          <ScrollableText size={size} className={cn('text-sm leading-relaxed', className)}>
            {translated}
          </ScrollableText>
        </div>
      )}
      {!hideControls && <div className="flex items-center gap-2 text-xs">
        {pending ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Translating…
          </span>
        ) : visible ? (
          <button type="button" onClick={(e) => {
              e.stopPropagation(); // controls live inside clickable rows (e.g. Shard results)
              setShowEnglish(false);
            }}
            onKeyDown={(e) => e.stopPropagation()}
            className="text-muted-foreground hover:text-foreground hover:underline">
            Hide English
          </button>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation(); // don't trigger the row's own click (navigation)
              void onTranslate();
            }}
            onKeyDown={(e) => e.stopPropagation()}
            className={cn('inline-flex items-center gap-1 hover:underline', NON_LATIN.test(text) ? 'text-primary' : 'text-muted-foreground hover:text-foreground')}
          >
            <Languages className="size-3" /> Translate to English
          </button>
        )}
        {error && !pending && <span className="text-destructive">Translation failed</span>}
      </div>}
    </div>
  );
}
