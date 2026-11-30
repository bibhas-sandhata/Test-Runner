// promptfoo extension hook used by every shard eval (`-x file://...:extensionHook`).
//
//  beforeEach -- waits for capacity in the shared Redis token buckets (requests/min and
//                tokens/min). The buckets live in Redis, so the limit holds across every
//                worker pod and every promptfoo process, not per process.
//  afterEach  -- appends the finished result to TR_LIVE_RESULTS (one JSON line per test) so
//                the Python worker can show live progress and checkpoint finished tests, and
//                debits the tokens the test actually used from the TPM bucket.
//
// Env (set by the Python worker):
//   TR_LIVE_RESULTS      jsonl file to append results to
//   TR_REDIS_URL         Redis for the buckets (unset = no rate limiting)
//   TR_RL_PREFIX         key prefix for the buckets
//   TR_RPM / TR_TPM      limits (0 = off)
//   TR_CALLS_PER_TEST    model calls one test costs against the RPM bucket
'use strict';

const fs = require('fs');

const RPM = Number(process.env.TR_RPM || 0);
const TPM = Number(process.env.TR_TPM || 0);
const CALLS_PER_TEST = Math.max(1, Number(process.env.TR_CALLS_PER_TEST || 2));
const PREFIX = process.env.TR_RL_PREFIX || 'tr:rl:';
const MAX_WAIT_MS = 10 * 60 * 1000;

// Token bucket refilled continuously at capacity/minute. Uses Redis TIME so pods with skewed
// clocks share one notion of "now".
//   mode "take":  take `cost` (cost 0 = just require a positive balance); returns 0 or ms to wait
//   mode "debit": subtract `cost` unconditionally (may go negative); returns 0
const BUCKET_LUA = `
local cap = tonumber(ARGV[1])
local cost = tonumber(ARGV[2])
local mode = ARGV[3]
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local rate = cap / 60000
local d = redis.call('HMGET', KEYS[1], 'b', 'ts')
local b = tonumber(d[1])
local ts = tonumber(d[2])
if b == nil then b = cap; ts = now end
b = math.min(cap, b + (now - ts) * rate)
local wait = 0
if mode == 'debit' then
  b = b - cost
elseif (cost > 0 and b >= cost) or (cost <= 0 and b > 0) then
  b = b - math.max(cost, 0)
else
  local deficit = (cost > 0) and (cost - b) or (1 - b)
  wait = math.ceil(deficit / rate)
end
redis.call('HSET', KEYS[1], 'b', tostring(b), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], 300000)
return wait
`;

let redis = null;
function getRedis() {
  if (!process.env.TR_REDIS_URL || (!RPM && !TPM)) return null;
  if (!redis) {
    const IORedis = require('ioredis');
    redis = new IORedis(process.env.TR_REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: true });
    redis.on('error', () => {});
    redis.defineCommand('trBucket', { numberOfKeys: 1, lua: BUCKET_LUA });
  }
  return redis;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function take(key, cap, cost) {
  const r = getRedis();
  if (!r || !cap) return;
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    let wait;
    try {
      wait = Number(await r.trBucket(PREFIX + key, cap, cost, 'take'));
    } catch {
      return; // Redis trouble never blocks a scan; provider 429s are still retried
    }
    if (!wait || Date.now() > deadline) return;
    await sleep(Math.min(wait, 5000) + Math.floor(Math.random() * 250));
  }
}

async function debit(key, cap, cost) {
  const r = getRedis();
  if (!r || !cap || !cost) return;
  try {
    await r.trBucket(PREFIX + key, cap, cost, 'debit');
  } catch {
    // best effort
  }
}

function tokensUsed(result) {
  const target = Number(result?.response?.tokenUsage?.total || 0);
  const grader = Number(result?.gradingResult?.tokensUsed?.total || 0);
  return target + grader;
}

module.exports.extensionHook = async function extensionHook(hookName, context) {
  if (hookName === 'beforeEach') {
    await take('rpm', RPM, CALLS_PER_TEST);
    await take('tpm', TPM, 0);
    return;
  }
  if (hookName === 'afterEach') {
    const result = context && context.result;
    if (result && process.env.TR_LIVE_RESULTS) {
      try {
        fs.appendFileSync(process.env.TR_LIVE_RESULTS, `${JSON.stringify(result)}\n`);
      } catch {
        // progress only; the final -o output is authoritative
      }
    }
    if (result) await debit('tpm', TPM, tokensUsed(result));
    return;
  }
  if (hookName === 'afterAll' && redis) {
    await redis.quit().catch(() => {});
    redis = null;
  }
};
