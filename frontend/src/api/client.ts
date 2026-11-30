// The generic, centralized API-calling mechanism: base URL resolution, retry with backoff,
// and idempotent-mutation handling -- the one fetch wrapper every domain context (RunContext,
// and any future <Domain>Context) builds its calls on. No domain-specific (run, ...) logic
// lives here.
//
// Talks to this repo's own backend (../backend) over plain HTTP with no authentication
// (trusted/internal networks only).

import * as topLoader from '../lib/topLoader';

export function getBaseUrl(): string {
  return import.meta.env.VITE_API_URL ?? 'http://localhost:4100';
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }

  /** The connection dropped or the server was briefly unavailable -- worth retrying. */
  get transient(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

/** Waits that grow: ~1s, ~2s, with jitter so concurrent callers don't retry in lockstep. */
const backoff = (attempt: number) => 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How many times a mutation waits on its own still-in-flight earlier attempt (409 + Retry-After). */
const IN_PROGRESS_MAX_WAITS = 10;

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

// JSON by default; pass a FormData `init.body` for multipart calls -- the browser sets
// its own Content-Type (with boundary) as long as one isn't set manually here, which it
// isn't, so the same function covers both cases.
//
// Retries: GET gets up to 3 tries on a transient failure (dropped connection, 502/503/504)
// since repeating a read can't do anything twice. A mutation (POST/PUT/PATCH/DELETE) gets
// up to 2 tries, but only because it carries an Idempotency-Key -- the backend's
// create-run route dedupe on that header and replay the first response rather than
// creating a second run, so a retried mutation is exactly as safe as a GET.
// Every request drives the top progress bar (counted, and invisible for fast answers).
export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  topLoader.start();
  try {
    return await sendRequest<T>(path, init);
  } finally {
    topLoader.done();
  }
}

async function sendRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const isMutation = method !== 'GET';
  const headers: Record<string, string> = { ...((init?.headers as Record<string, string>) ?? {}) };
  if (isMutation && !headers['Idempotency-Key']) {
    headers['Idempotency-Key'] = newIdempotencyKey();
  }

  const url = getBaseUrl().replace(/\/$/, '') + path;
  const tries = isMutation ? 2 : 3;

  for (let attempt = 1; ; attempt++) {
    const last = attempt >= tries;
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers });
    } catch {
      if (last) throw new ApiError(0, "Can't reach the backend. Check your connection and try again.");
      await sleep(backoff(attempt));
      continue;
    }

    if ([502, 503, 504].includes(res.status) && !last) {
      await sleep(backoff(attempt));
      continue;
    }

    // Our own earlier attempt (same Idempotency-Key) is still running server-side: wait for
    // it to finish and pick up its stored response instead of reporting a false failure.
    if (res.status === 409 && res.headers.get('Retry-After') && isMutation && attempt < IN_PROGRESS_MAX_WAITS) {
      await sleep(1000 * Number(res.headers.get('Retry-After') || 1));
      continue;
    }

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(res.status, body?.error || `request failed with status ${res.status}`);
    }
    return body as T;
  }
}
