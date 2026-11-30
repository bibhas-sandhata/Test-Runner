import { createHash } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';

// Idempotency for every mutating request (POST/PUT/PATCH/DELETE) that carries an
// `Idempotency-Key` header -- the frontend sends one on every mutation and reuses it when it
// retries, so a retried request never does the work twice.
//
//  - The key is claimed atomically (INSERT ... ON CONFLICT DO NOTHING) BEFORE the handler
//    runs, so two concurrent requests with the same key can't both execute.
//  - Completed (2xx/4xx) responses are stored and replayed verbatim for the same key.
//  - Same key + different method/path/body -> 422, never a silent replay of something else.
//  - Same key while the first request is still running -> 409 (client may retry shortly).
//  - 5xx responses are NOT stored: the claim is released so a retry can run the work again.
//  - Keys expire after KEY_TTL_HOURS.

export const KEY_TTL_HOURS = 24;
const MAX_KEY_LENGTH = 200;
const IN_PROGRESS = 0;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Fingerprint of what the request asks for: method + route + body. */
export function requestFingerprint(req: Request): string {
  return createHash('sha256')
    .update(`${req.method} ${req.baseUrl}${req.path}\n${stableStringify(req.body ?? null)}`)
    .digest('hex');
}

export function idempotency(pool: Pool) {
  return async function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const key = req.header('Idempotency-Key');
    if (!key) return next();
    if (key.length > MAX_KEY_LENGTH) {
      res.status(400).json({ error: `Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters` });
      return;
    }

    const fingerprint = requestFingerprint(req);
    try {
      const claimed = await pool.query(
        `INSERT INTO idempotency_keys (key, request_hash, response_status, response_body)
         VALUES ($1, $2, $3, 'null'::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [key, fingerprint, IN_PROGRESS]
      );

      if (claimed.rowCount === 0) {
        const { rows } = await pool.query(
          `SELECT request_hash, response_status, response_body, created_at FROM idempotency_keys WHERE key=$1`,
          [key]
        );
        const existing = rows[0];
        if (!existing) return next(); // expired/released between the two queries -- just run it
        if (existing.request_hash !== fingerprint) {
          res.status(422).json({ error: 'Idempotency-Key was already used for a different request' });
          return;
        }
        if (existing.response_status === IN_PROGRESS) {
          res.setHeader('Retry-After', '1');
          res.status(409).json({ error: 'A request with this Idempotency-Key is still being processed' });
          return;
        }
        res.setHeader('Idempotent-Replayed', 'true');
        res.status(existing.response_status).json(existing.response_body);
        return;
      }
    } catch (err) {
      return next(err);
    }

    // We own the key: capture the handler's JSON response, then persist or release it.
    const originalJson = res.json.bind(res);
    let settled = false;
    res.json = (body: unknown) => {
      if (!settled) {
        settled = true;
        const status = res.statusCode;
        const persist =
          status >= 500
            ? pool.query(`DELETE FROM idempotency_keys WHERE key=$1 AND response_status=$2`, [key, IN_PROGRESS])
            : pool.query(`UPDATE idempotency_keys SET response_status=$2, response_body=$3 WHERE key=$1`, [
                key,
                status,
                JSON.stringify(body ?? null),
              ]);
        persist.catch((err) => console.error('failed to record idempotency key', err));
      }
      return originalJson(body);
    };
    // A handler that dies without responding must not leave the key stuck "in progress".
    res.on('close', () => {
      if (!settled) {
        settled = true;
        pool.query(`DELETE FROM idempotency_keys WHERE key=$1 AND response_status=$2`, [key, IN_PROGRESS]).catch(() => {});
      }
    });
    next();
  };
}

/** Drops keys older than the TTL. Cheap; run on startup and hourly. */
export async function pruneIdempotencyKeys(pool: Pool): Promise<number> {
  const res = await pool.query(`DELETE FROM idempotency_keys WHERE created_at < now() - ($1 || ' hours')::interval`, [String(KEY_TTL_HOURS)]);
  return res.rowCount ?? 0;
}
