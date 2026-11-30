import { createHash } from 'crypto';
import translate from 'google-translate-api-x';
import { TTL, type Cache } from '../cache';
import { backoffMs, classifyError, sleep } from '../execution/errors';

// Translate test-case text (attacks, outputs, grader reasons) to English for reviewers who
// don't read the source language. Uses the google-translate-api-x library (machine
// translation, source language auto-detected) -- no LLM involved. Note: the text is sent to
// Google's public translate endpoint. Translations are cached in Redis per text (shared by
// all API processes, kept for 30 days), so each distinct text is translated once.

const MAX_TEXT_CHARS = 5000; // Google's per-request text limit
const MAX_BATCH = 50;
function cacheKey(text: string): string {
  return 'translate:en:' + createHash('sha256').update(text).digest('hex');
}

/** One batched call for many texts (the batch endpoint is the least rate-limited). */
async function translateBatch(texts: string[]): Promise<string[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await translate(
        texts.map((t) => t.slice(0, MAX_TEXT_CHARS)),
        { from: 'auto', to: 'en', forceBatch: true, rejectOnPartialFail: false }
      );
      return (res as ({ text: string } | null)[]).map((r, i) => r?.text ?? texts[i]);
    } catch (err) {
      const message = (err as Error).message;
      if (attempt >= 2 || classifyError(message) === 'permanent') throw new Error(`translation failed: ${message}`);
      await sleep(backoffMs(attempt + 1, 1000, 8000));
    }
  }
}

/** Translates many texts to English (deduplicated, cached, batched). */
export async function translateTexts(cache: Cache, texts: string[]): Promise<string[]> {
  if (texts.length > MAX_BATCH) throw new Error(`at most ${MAX_BATCH} texts per request`);
  const unique = [...new Set(texts.filter((t) => typeof t === 'string' && t.trim()))];
  const known = new Map<string, string>();
  (await cache.getMany(unique.map(cacheKey))).forEach((hit, i) => hit !== null && known.set(unique[i], hit));
  const todo = unique.filter((t) => !known.has(t));
  if (todo.length) {
    const out = await translateBatch(todo);
    todo.forEach((t, i) => known.set(t, out[i]));
    await cache.setMany(todo.map((t, i) => [cacheKey(t), out[i]] as [string, string]), TTL.translation);
  }
  return texts.map((t) => (typeof t === 'string' && t.trim() ? known.get(t) ?? t : t));
}
