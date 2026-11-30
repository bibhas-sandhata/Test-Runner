# Python backend (FastAPI + BullMQ)

A drop-in replacement for `../backend` (Node). It has the same routes, response shapes, Postgres schema and queue
names, so the React UI works unchanged. It implements the architecture in *Promptfoo Custom App: CLI Token,
Architecture, and Where Evals Run*:

- **Evals run in our workers.** The on-prem promptfoo Enterprise server only handles login and stores and views
  results.
- The **API** validates, records and enqueues. It never runs an eval inside a request.
- **Workers** split each run into chunks and run `promptfoo eval` on each chunk as a subprocess (Node is in the
  image only for this).
- A finished run is **pushed to Enterprise as one eval**: the worker merges the chunks, then runs
  `promptfoo import` and `promptfoo share`.

```
POST /runs ──► Postgres run row ──► redteam-generate queue ──► worker: promptfoo redteam generate
                                                    │
              suite.json: each test classified ◄────┘   (by its promptfoo `provider`, see below)
                     │                    │                     │
             single-turn             iterative             multi-turn
          shards of 25 tests        1 test per job        1 test per job
                     │                    │                     │
        promptfoo-shards   promptfoo-shards-iterative   promptfoo-shards-multiturn   (BullMQ, Redis)
                     │                    │                     │
     worker pods (one KEDA-scaled deployment per queue): promptfoo eval -c job.json -x eval_hook
                     │   hook: shared Redis RPM/TPM buckets + live per-test checkpoint
                     │   per-run worker limit: at most `maxWorkers` of a run's jobs active at once
                     ▼
            last job ──► aggregate (merged.jsonl, summary.json) ──► enterprise-push queue ─► import + share
                                                               └──► run-callback queue ─► signed POST to CI/CD
```

### Which queue a test goes to

Decided per test case from the `provider` promptfoo attaches when a test needs a live attacker
([redteam/multiturn.py](app/redteam/multiturn.py)), so strategies that can produce either kind (`layer`, `custom`) are
handled without special cases:

| Test case has | Kind | Queue | Job size |
|---|---|---|---|
| no provider | single-turn | `promptfoo-shards` | `DEFAULT_SHARD_SIZE` (25) |
| `promptfoo:redteam:iterative`, `:iterative:tree`, `:iterative:meta`, `:best-of-n`, any other `promptfoo:redteam:*` | iterative | `promptfoo-shards-iterative` | `ITERATIVE_SHARD_SIZE` (1) |
| `promptfoo:redteam:crescendo`, `goat`, `hydra`, `goblin`, `mischievous-user`, `custom[:x]` | multi-turn | `promptfoo-shards-multiturn` | `MULTITURN_SHARD_SIZE` (1) |

## Run locally

```
docker compose up -d redis postgres          # from the repo root
cd backend-py
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt   # (bin/ on Linux/macOS)
npm ci                                       # promptfoo CLI + ioredis for the eval hook
python -m playwright install chromium        # only for PDF export
.venv/Scripts/python -m app                  # API + workers on :4100, reads ../.env
```

Everything in Docker: from the repo root, run `docker compose up -d --build`. The UI is on `:8080` and the API on `:4100`.
The old Node backend is still available with `docker compose --profile node up backend-node`.

Settings are listed in [.env.example](.env.example).

## How the plan is implemented

| Plan item | Where |
|---|---|
| Token only in backend env, never in frontend | `PROMPTFOO_API_KEY` is read by `config.py` and passed **only** to `auth login` / `import` / `share` ([promptfoo/cli.py](app/promptfoo/cli.py)). promptfoo turns on "cloud mode" whenever that variable is set, so eval and generate subprocesses never receive it. |
| Non-interactive login per job/pod | `promptfoo auth login --host --api-key [--team]` runs once per worker process into its own config dir. |
| Per-pod ephemeral SQLite | Each CLI run gets a throwaway `PROMPTFOO_CONFIG_DIR` under `WORKER_STATE_DIR`, so no two promptfoo processes share a database. The disk cache is shared within a process. |
| Chunks on BullMQ workers | [services/runs.py](app/services/runs.py) creates the chunks. [workers/main.py](app/workers/main.py) processes them. Multi-turn attacks get their own queue. |
| Deterministic jobId, retries with backoff + jitter, lockDuration, removeOn* | `runId_shardIndex_generation`, `attempts` with exponential backoff (jitter 0.5), 5-min lock, `removeOnComplete: 1000`. Results live in Postgres + files, not in job return values. |
| BullMQ limiter (shared in Redis) | `SHARD_LIMITER_MAX` / `SHARD_LIMITER_DURATION_MS` |
| Token bucket for RPM / TPM | [eval_hook.cjs](app/promptfoo/hooks/eval_hook.cjs) waits in `beforeEach` (an atomic Lua bucket using Redis `TIME`) and charges each test's actual tokens in `afterEach`. It throttles every pod and every process together. |
| On 429: `worker.rateLimit(ms)` + `RateLimitError` | promptfoo backs off on 429 itself, then the worker retries the remaining tests in rounds. If a chunk is still rate-limited after that, the worker pauses the queue for every worker and re-queues the job without spending an attempt (bounded by `MAX_RATE_LIMITED_REQUEUES`). |
| Idempotent retries | Each finished test is checkpointed as it completes, so a retried chunk never re-sends finished tests. |
| Telemetry off | `PROMPTFOO_DISABLE_TELEMETRY=1` and `PROMPTFOO_DISABLE_UPDATE=1` on every subprocess. |
| Red-team remote generation | `PROMPTFOO_DISABLE_REMOTE_GENERATION=true` turns it off. It is **off by default to match current behaviour**, so decide this for data residency. |
| Merge per-chunk evals in Enterprise (open item) | Settled: the chunks are merged into a single eval export, then `import --new-id` and `share` push it. Our Postgres stays the system of record. `POST /runs/:id/push-enterprise` re-pushes a run. |
| UI behind SSO | `AUTH_MODE=proxy` (SSO proxy / ALB OIDC in front of UI + API) or `AUTH_MODE=oidc` (Bearer JWT). Service keys go in `X-API-Key`. `created_by` is stored on each run. |

## Sizing

Each job is a separate `promptfoo eval` process, about 5–8 s to start and a few hundred MB of memory. That is why
single-turn tests (1 call each) are grouped into shards of ~25, while iterative and multi-turn tests (many calls,
minutes each) run one per job: their startup cost is small next to the test, and spreading them across pods matters
more. In-flight model calls ≈ `pods × jobs per pod × tests in parallel per job`. Keep that under the provider quota and
set `MODEL_RPM`/`MODEL_TPM` as the hard global cap.

## Deploying (EKS + KEDA)

[deploy/helm/test-runner](../deploy/helm/test-runner) deploys the API plus one worker Deployment per queue group
(`single`, `iterative`, `multiturn`, and `control` for generate/push/callback). Each worker deployment sets
`WORKER_QUEUES` and has a KEDA `ScaledObject` watching `bull:<queue>:wait` and `bull:<queue>:active`, so it scales
from zero on waiting jobs and does not scale down while jobs are still running. Set `maxReplicas` per group from the
model quota. All pods share a ReadWriteMany volume (EFS) for run files. Secrets come from an existing Secret, or from
AWS Secrets Manager through External Secrets (`externalSecret.enabled`).

## New API surface (beyond the Node backend)

- `POST /runs` also accepts `maxWorkers` (1–500: most of the run's jobs active at once across all pods) and
  `callbackUrl` (CI/CD callback; the host must be in `CALLBACK_ALLOWED_HOSTS`).
- `POST /runs/:id/callback` re-sends the callback of a finished run.
- `GET /runs/:id` also returns `workers` (per-worker progress), and `turnGroups` now has an `iterative` group.
  `POST /runs/:id/start` returns `testsByKind`.
- `POST /runs/:id/push-enterprise` re-queues the Enterprise push for a finished run.
- `GET /me` returns the authenticated identity.
- Run rows also include `created_by`, `enterprise_status`, `enterprise_eval_id`, `enterprise_url` and `enterprise_error`.
  Shard rows include `rateLimitedRequeues`.
- The admin queue also lists `promptfoo-shards-iterative`, `enterprise-push` and `run-callback`.

## CI/CD callback

When a run with a `callbackUrl` finishes (complete, complete with failures, failed or cancelled), the worker POSTs:

```
X-TestRunner-Event: run.finished
X-TestRunner-Delivery: <id, stable across retries>
X-TestRunner-Timestamp: <unix seconds>
X-TestRunner-Signature: sha256=<hex HMAC-SHA256(CALLBACK_SECRET, "<timestamp>.<raw body>")>

{"event":"run.finished","runId":"…","status":"complete","durationSeconds":812.4,
 "totals":{"tests":3000,"pass":2710,"fail":284,"error":6,"attackSuccessRate":0.095,…},
 "byQueue":[{"kind":"single","tests":2100,…},{"kind":"iterative",…},{"kind":"multiturn",…}],
 "links":{"run":"https://…/runs/…","enterprise":"…"}}
```

The receiver should recompute the HMAC, compare it in constant time, and reject timestamps older than ~5 minutes.
5xx, 408, 429 and network errors are retried with backoff (`CALLBACK_MAX_ATTEMPTS`). Other 4xx responses are not
retried. Redirects are not followed. The outcome is stored on the run (`callback_status`, `callback_error`).
