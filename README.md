# promptfoo orchestrator

Red teaming at scale with [promptfoo](https://www.promptfoo.dev/): give the target's prompt,
choose plugins/strategies, generate adversarial test cases, then run them sharded across
BullMQ workers.

```
frontend/   React + Vite UI
backend/    Express API + BullMQ workers (promptfoo in-process), Postgres + Redis
runs/       per-run artifacts (source config, generated suite, shard outputs, logs)
```

There is no authentication -- run on a trusted/internal network only.

## Flow

1. **Target + prompt** -- `POST /runs` with a `target`, the prompt, plugins, strategies,
   optional purpose / custom policy and an optional `grader`. Target types:
   - `provider` -- a model by promptfoo provider id (`"default"` = the org Azure deployment).
     The prompt is its **system prompt**; attacks arrive as the user turn (or wherever
     `{{prompt}}` appears in it).
   - `http` -- your app's API: url, method, headers, body template containing `{{prompt}}`,
     optional `transformResponse` path.
   - `websocket` -- url, message template containing `{{prompt}}`, optional response path.
   - `custom` -- a `.py`/`.js` provider script from `backend/configs/` (`CUSTOM_PROVIDERS_DIR`);
     see `backend/configs/example-provider.js`.
   For endpoint/script targets the prompt is optional app context (used as the purpose).
   The grader (generates attacks + judges responses) defaults to the org Azure deployment;
   any other provider needs its API key in the backend env (`OPENAI_API_KEY`, ...).
2. **Generate** -- a `redteam-generate` job runs `redteam.generate()` with
   `GENERATE_MAX_CONCURRENCY` parallel calls and writes a self-contained `suite.json`.
   Status: `generating` -> `generated`.
3. **Run** -- automatically (`autoRun: true`, default) or via `POST /runs/:id/start` after
   reviewing `GET /runs/:id/testcases`. Test cases are split into shards; each shard job
   evaluates only its own slice. Status: `running` -> `aggregating` ->
   `complete` / `complete_with_failures`.

Other actions: `POST /runs/:id/cancel`, `POST /runs/:id/retry-failed` (re-queues dead shards
with the run's own tuning).

## Throughput knobs

| Env | Default | Meaning |
|---|---|---|
| `SHARD_WORKER_CONCURRENCY` | 4 | shards executing at once per worker process |
| `DEFAULT_PER_SHARD_CONCURRENCY` | 8 | parallel LLM calls inside one shard |
| `DEFAULT_SHARD_SIZE` | 25 | test cases per shard |
| `GENERATE_WORKER_CONCURRENCY` | 2 | scans generating at once |
| `GENERATE_MAX_CONCURRENCY` | 8 | parallel LLM calls inside one generation |
| `ROLE` | `all` | `api` / `worker` to split processes and scale workers horizontally |

## Running

Copy `.env.example` to `.env` and set `AZURE_API_HOST`, `AZURE_DEPLOYMENT_NAME`, `AZURE_API_KEY`.

Everything in Docker:

```
docker compose up -d --build     # UI http://localhost:8080, API http://localhost:4100
```

Local dev:

```
docker compose up -d redis postgres
cd backend  && npm install && npm run dev     # API + workers on :4100 (reads ../.env)
cd frontend && npm install && npm run dev     # UI on :5173 (VITE_API_URL from frontend/.env or env)
```
