// Classifies failures so retries are spent only where they can help.
//
//  transient  -> worth retrying with backoff (rate limits, timeouts, 5xx, network blips)
//  permanent  -> retrying can't succeed (bad request/config, auth, not found); fail fast
//
// Classification is by message because provider SDKs (OpenAI/Azure, Vertex, HTTP targets)
// surface errors as plain strings with the status code embedded.

export type ErrorClass = 'transient' | 'permanent';

const TRANSIENT = [
  /\b(408|425|429|500|502|503|504|520|521|522|523|524|529)\b/,
  /rate[ -]?limit|too many requests|quota exceeded|resource[_ ]exhausted|throttl/i,
  /timed? ?out|timeout|deadline exceeded|ETIMEDOUT|ESOCKETTIMEDOUT/i,
  /ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|network error|fetch failed/i,
  /overloaded|temporarily unavailable|service unavailable|internal server error|bad gateway|try again/i,
];

const PERMANENT = [
  /\b(400|401|403|404|405|413|415|422)\b/,
  /invalid (json )?payload|invalid request|invalid argument|unknown name|cannot find field|unrecognized|malformed/i,
  /authentication failed|unauthori[sz]ed|forbidden|permission denied|invalid api key|api key not valid|credentials?/i,
  /not found|does not exist|no such (model|deployment)|model .* not (found|supported)/i,
  /is required|must be|not configured|missing (config|parameter)/i,
];

/** Transient wins over permanent when both match (e.g. "429 ... invalid quota" is still a rate limit). */
export function classifyError(message: string | null | undefined): ErrorClass {
  const m = message ?? '';
  if (TRANSIENT.some((r) => r.test(m))) return 'transient';
  if (PERMANENT.some((r) => r.test(m))) return 'permanent';
  // Unknown: assume transient so a novel blip doesn't kill a long scan; attempts are capped.
  return 'transient';
}

/** Exponential backoff with full jitter: random in [0, base * 2^attempt], capped. */
export function backoffMs(attempt: number, baseMs = 2000, capMs = 60_000): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.floor(ceiling / 2 + Math.random() * (ceiling / 2));
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
