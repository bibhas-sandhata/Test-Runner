import { createHash } from 'crypto';
import type IORedis from 'ioredis';

// Redis-backed response cache shared by every API process. Only used for data that is
// immutable or slow-changing (catalogs, translations, generated test cases, results of
// finished runs). Any Redis failure degrades to "no cache" -- it never fails a request.

const PREFIX = 'tr:cache:';

export const TTL = {
  catalog: 24 * 60 * 60,
  translation: 30 * 24 * 60 * 60,
  testCases: 10 * 60,
  finishedResults: 10 * 60,
} as const;

export interface Cache {
  /** Returns the cached value, or computes, stores and returns it. `hit` says which. */
  getOrSet<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<{ value: T; hit: boolean }>;
  getMany(keys: string[]): Promise<(string | null)[]>;
  setMany(entries: [string, string][], ttlSeconds: number): Promise<void>;
}

/** Stable short key from any parts (objects are JSON-serialised). */
export function cacheKey(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
}

export function createCache(redis: IORedis): Cache {
  return {
    async getOrSet<T>(key: string, ttlSeconds: number, compute: () => Promise<T>) {
      const k = PREFIX + key;
      try {
        const cached = await redis.get(k);
        if (cached !== null) return { value: JSON.parse(cached) as T, hit: true };
      } catch {
        // Redis unavailable: fall through and compute.
      }
      const value = await compute();
      redis.set(k, JSON.stringify(value), 'EX', ttlSeconds).catch(() => {});
      return { value, hit: false };
    },
    async getMany(keys) {
      if (!keys.length) return [];
      try {
        return await redis.mget(keys.map((k) => PREFIX + k));
      } catch {
        return keys.map(() => null);
      }
    },
    async setMany(entries, ttlSeconds) {
      if (!entries.length) return;
      const pipeline = redis.pipeline();
      for (const [k, v] of entries) pipeline.set(PREFIX + k, v, 'EX', ttlSeconds);
      await pipeline.exec().catch(() => {});
    },
  };
}
