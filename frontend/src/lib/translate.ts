import { useSyncExternalStore } from 'react';
import { apiRequest } from '@/api/client';

// Client-side translation store: every text is translated at most once per session (the
// server caches too). Components subscribe so a table-level "translate page" fills every
// cell at once, and "show English" can be toggled page-wide.

const translations = new Map<string, string>();
const pending = new Set<string>();
const failed = new Map<string, string>();
const listeners = new Set<() => void>();
let showEnglishEverywhere = false;
let version = 0;

function emit() {
  version += 1;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const BATCH = 50;

/** Translates any texts not already known (batched to the server). */
export async function translateTexts(texts: string[]): Promise<void> {
  const todo = [...new Set(texts.filter((t) => t && t.trim() && !translations.has(t) && !pending.has(t)))];
  if (!todo.length) return;
  todo.forEach((t) => {
    pending.add(t);
    failed.delete(t);
  });
  emit();
  try {
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      const { translations: out } = await apiRequest<{ translations: string[] }>('/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: chunk }),
      });
      chunk.forEach((t, j) => translations.set(t, out[j] ?? t));
    }
  } catch (err) {
    todo.forEach((t) => failed.set(t, (err as Error).message));
    throw err;
  } finally {
    todo.forEach((t) => pending.delete(t));
    emit();
  }
}

export function setShowEnglishEverywhere(on: boolean) {
  showEnglishEverywhere = on;
  emit();
}

/** Re-renders the caller whenever translations change. */
export function useTranslationStore() {
  useSyncExternalStore(subscribe, () => version);
  return {
    get: (text: string) => translations.get(text),
    isPending: (text: string) => pending.has(text),
    errorFor: (text: string) => failed.get(text),
    showEnglishEverywhere,
  };
}
