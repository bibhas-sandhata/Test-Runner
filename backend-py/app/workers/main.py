"""BullMQ workers: red team generation, test execution on three queues, Enterprise push and
CI/CD callbacks.

Execution is mixed: single-turn tests run in shards of ~25 inside one promptfoo process;
iterative and multi-turn tests run one test per job so they spread across workers. Each process
consumes the queues in WORKER_QUEUES, so every queue can be its own KEDA-scaled deployment.
In-flight model calls ~= pods x jobs per pod x tests in parallel per job, capped globally by the
Redis token buckets (MODEL_RPM / MODEL_TPM) and the BullMQ limiter (SHARD_LIMITER_*). A run's
`max_workers` caps how many of its jobs are active at once across all pods.
"""

from __future__ import annotations

import logging
import os
import socket
import time
import uuid
from pathlib import Path
from typing import Any

from bullmq import DelayedError, UnrecoverableError, Worker

from ..errors import classify_error
from ..execution.results import read_shard_output_counts
from ..execution.run_shard import PermanentShardError, RateLimitedShard, ShardCancelled, ShardOptions, run_shard
from ..promptfoo.cli import PromptfooCli
from ..queues import QUEUE_ALIASES
from ..redteam.generate import generate_test_suite
from ..services.callback import CallbackRejected, deliver as deliver_callback, mark_gave_up as callback_gave_up
from ..services.enterprise import push_run
from ..services.runs import SOURCE_CONFIG_FILE, Deps, record_generated_suite, start_execution
from .finalize import enqueue_callback, maybe_finalize_run

log = logging.getLogger(__name__)
LOCK_MS = 5 * 60 * 1000


def _max_attempts(job: Any) -> int:
    a = job.opts.get("attempts")
    return a if isinstance(a, int) and a > 0 else 1


class Workers:
    def __init__(self, deps: Deps):
        self.deps = deps
        self.cli = PromptfooCli(deps.config)
        self.workers: list[Worker] = []
        # Shown on the dashboard's per-worker progress (pod name in Kubernetes).
        self.worker_id = f"{os.environ.get('POD_NAME') or socket.gethostname()}-{os.getpid()}"

    @property
    def push_enabled(self) -> bool:
        ent = self.deps.config.enterprise
        return ent.enabled and ent.push_results

    # -- generation ------------------------------------------------------------------------
    async def process_generate(self, job: Any, token: str) -> None:
        pool, config = self.deps.pool, self.deps.config
        run_id, run_dir = job.data["runId"], Path(job.data["runDir"])
        rec = await pool.fetchrow("SELECT status, max_concurrency FROM runs WHERE id=$1", uuid.UUID(run_id))
        if rec is None or rec["status"] != "generating":
            return  # cancelled or deleted meanwhile
        scan_max = rec["max_concurrency"]
        concurrency = min(scan_max, config.generate_max_concurrency) if scan_max else config.generate_max_concurrency
        try:
            generated = await generate_test_suite(
                self.cli,
                run_dir=run_dir,
                source_config=SOURCE_CONFIG_FILE,
                log_path=run_dir / "redteam-generate.log",
                timeout_ms=config.generate_timeout_ms,
                max_concurrency=concurrency,
                cache=config.cache,
            )
            recorded = await record_generated_suite(self.deps, run_id, generated)
            if recorded and recorded["autoRun"]:
                await start_execution(self.deps, run_id)
        except Exception as err:
            message = str(err)
            permanent = classify_error(message) == "permanent"
            last = job.attemptsMade + 1 >= _max_attempts(job)
            if permanent or last:
                await pool.execute(
                    "UPDATE runs SET status='failed', error=$2, completed_at=now() WHERE id=$1 AND status IN ('generating','generated')",
                    uuid.UUID(run_id),
                    message if permanent else f"{message} (gave up after {_max_attempts(job)} attempts)",
                )
                await enqueue_callback(pool, self.deps.queues, run_id)
                if permanent:
                    raise UnrecoverableError(message) from None
            raise

    # -- per-run worker limit --------------------------------------------------------------
    async def _claim_slot(self, rid: uuid.UUID, sid: uuid.UUID, output_path: Path) -> str:
        """Marks the job active unless its run already has `max_workers` active jobs.
        Returns 'claimed', 'full' or 'stopped' (the run is no longer running). The advisory
        lock serialises claims for one run across every pod."""
        async with self.deps.pool.acquire() as conn, conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", str(rid))
            run = await conn.fetchrow("SELECT status, max_workers FROM runs WHERE id=$1", rid)
            if run is None or run["status"] != "running":
                return "stopped"
            if run["max_workers"]:
                active = await conn.fetchval(
                    "SELECT COUNT(*) FROM shard_jobs WHERE run_id=$1 AND status='active' AND id<>$2", rid, sid
                )
                if active >= run["max_workers"]:
                    return "full"
            await conn.execute(
                """UPDATE shard_jobs SET status='active', attempts=attempts+1, started_at=now(), output_path=$2,
                          pass_count=NULL, fail_count=NULL, error_count=NULL, error=NULL, finished_at=NULL, worker_id=$3
                   WHERE id=$1""",
                sid, str(output_path), self.worker_id,
            )
        return "claimed"

    # -- shards ----------------------------------------------------------------------------
    async def process_shard(self, worker_ref: list, job: Any, token: str) -> None:
        pool, config = self.deps.pool, self.deps.config
        d = job.data
        run_id = d["runId"]
        rid, sid = uuid.UUID(run_id), uuid.UUID(d["shardJobId"])
        run_dir = Path(d["runDir"])

        output_path = run_dir / f"shard-{d['shardIndex']}.jsonl"
        log_path = run_dir / f"shard-{d['shardIndex']}.log"

        claim = await self._claim_slot(rid, sid, output_path)
        if claim == "stopped":
            await pool.execute("UPDATE shard_jobs SET status='cancelled', finished_at=now() WHERE id=$1 AND status<>'done'", sid)
            return
        if claim == "full":
            # The run is at its worker limit: park the job (no attempt spent) and free this slot
            # for another run's job.
            await job.moveToDelayed(int(time.time() * 1000) + config.run_slot_wait_ms, token)
            raise DelayedError()

        run_dir.mkdir(parents=True, exist_ok=True)
        output_path.unlink(missing_ok=True)  # remove (not truncate) so the results index is invalidated
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"\n[attempt {job.attemptsMade + 1} started on {self.worker_id}]\n")

        async def on_progress(p: dict) -> None:
            try:
                await job.updateProgress(p)
                await pool.execute(
                    "UPDATE shard_jobs SET pass_count=$2, fail_count=$3, error_count=0 WHERE id=$1 AND status='active'",
                    sid, p["pass"], p["fail"],
                )
            except Exception:  # noqa: BLE001
                pass

        async def is_cancelled() -> bool:
            return await pool.fetchval("SELECT status FROM runs WHERE id=$1", rid) != "running"

        opts = ShardOptions(
            run_id=run_id,
            run_dir=run_dir,
            shard_index=d["shardIndex"],
            range_start=d["rangeStart"],
            range_end=d["rangeEnd"],
            output_path=output_path,
            log_path=log_path,
            concurrency=d["perShardConcurrency"],
            timeout_ms=d["shardTimeoutMs"],
        )
        try:
            counts = await run_shard(self.cli, config, opts, on_progress=on_progress, is_cancelled=is_cancelled)
        except ShardCancelled:
            await pool.execute("UPDATE shard_jobs SET status='cancelled', finished_at=now() WHERE id=$1", sid)
            await maybe_finalize_run(pool, self.deps.queues, self.push_enabled, run_dir, run_id)
            return
        except RateLimitedShard as err:
            rl = config.rate_limit
            requeues = await pool.fetchval(
                "UPDATE shard_jobs SET rate_limited_requeues=rate_limited_requeues+1 WHERE id=$1 RETURNING rate_limited_requeues", sid
            )
            if requeues <= rl.max_rate_limited_requeues:
                # Provider quota exhausted: pause this queue for every worker (Redis-backed) and put the
                # job back without spending an attempt. Finished tests stay in the checkpoint.
                await pool.execute(
                    "UPDATE shard_jobs SET status='pending', error=$2 WHERE id=$1",
                    sid, f"rate limited, requeued ({requeues}/{rl.max_rate_limited_requeues}): {err}",
                )
                await worker_ref[0].rateLimit(rl.requeue_delay_ms)
                raise Worker.RateLimitError() from None
            await self._fail_shard(job, sid, output_path, run_dir, run_id, f"{err} (gave up after {requeues - 1} rate-limit requeues)", permanent=True)
            raise UnrecoverableError(str(err)) from None
        except Exception as err:
            message = str(err)
            permanent = isinstance(err, PermanentShardError) or classify_error(message) == "permanent"
            await self._fail_shard(job, sid, output_path, run_dir, run_id, message, permanent=permanent)
            if permanent:
                raise UnrecoverableError(message) from None
            raise

        await pool.execute(
            "UPDATE shard_jobs SET status='done', pass_count=$2, fail_count=$3, error_count=$4, finished_at=now(), error=NULL WHERE id=$1",
            sid, counts["pass"], counts["fail"], counts["error"],
        )
        await maybe_finalize_run(pool, self.deps.queues, self.push_enabled, run_dir, run_id)

    async def _fail_shard(self, job: Any, sid: uuid.UUID, output_path: Path, run_dir: Path, run_id: str, message: str, *, permanent: bool) -> None:
        pool = self.deps.pool
        last = permanent or job.attemptsMade + 1 >= _max_attempts(job)
        c = read_shard_output_counts(str(output_path))
        await pool.execute(
            "UPDATE shard_jobs SET status=$2, error=$3, pass_count=$4, fail_count=$5, error_count=$6, finished_at=now() WHERE id=$1",
            sid, "dead" if last else "failed", message[:4000], c["pass"], c["fail"], c["error"],
        )
        if last:
            await maybe_finalize_run(pool, self.deps.queues, self.push_enabled, run_dir, run_id)

    # -- Enterprise push -------------------------------------------------------------------
    async def process_push(self, job: Any, token: str) -> dict:
        if not self.push_enabled:
            return {"skipped": "enterprise push disabled"}
        return await push_run(self.deps.pool, self.deps.config, self.cli, job.data["runId"], Path(job.data["runDir"]))

    # -- CI/CD callback ---------------------------------------------------------------------
    async def process_callback(self, job: Any, token: str) -> dict:
        run_id = job.data["runId"]
        try:
            return await deliver_callback(self.deps.pool, self.deps.config, run_id, str(job.id))
        except CallbackRejected as err:
            raise UnrecoverableError(str(err)) from None
        except Exception as err:
            if job.attemptsMade + 1 >= _max_attempts(job):
                await callback_gave_up(self.deps.pool, run_id, f"{err} (gave up after {_max_attempts(job)} attempts)")
            raise

    # -- lifecycle -------------------------------------------------------------------------
    def start(self) -> None:
        config = self.deps.config
        self.cli.prepare()
        base = {"connection": config.redis_url, "lockDuration": LOCK_MS, "stalledInterval": 30_000, "maxStalledCount": 2}
        limiter = (
            {"limiter": {"max": config.rate_limit.shard_jobs_max, "duration": config.rate_limit.shard_jobs_duration_ms}}
            if config.rate_limit.shard_jobs_max > 0
            else {}
        )

        def shard_worker(queue: str, concurrency: int) -> Worker:
            ref: list = []

            async def processor(job: Any, token: str) -> None:
                await self.process_shard(ref, job, token)

            w = Worker(queue, processor, {**base, **limiter, "concurrency": concurrency})
            ref.append(w)
            return w

        wanted = set(config.worker_queues)
        q = QUEUE_ALIASES
        self.workers = []
        if "generate" in wanted:
            self.workers.append(Worker(q["generate"], self.process_generate, {**base, "concurrency": config.generate_worker_concurrency}))
        # The three execution queues share one processor; each has its own concurrency, so slow
        # iterative / multi-turn jobs never occupy the slots single-turn shards need.
        if "single" in wanted:
            self.workers.append(shard_worker(q["single"], config.shard_worker_concurrency))
        if "iterative" in wanted:
            self.workers.append(shard_worker(q["iterative"], config.iterative_worker_concurrency))
        if "multiturn" in wanted:
            self.workers.append(shard_worker(q["multiturn"], config.multi_turn_worker_concurrency))
        if "push" in wanted:
            self.workers.append(Worker(q["push"], self.process_push, {**base, "concurrency": 1}))
        if "callback" in wanted:
            self.workers.append(Worker(q["callback"], self.process_callback, {**base, "concurrency": 4}))
        for w in self.workers:
            w.on("failed", lambda job, err, *_: log.error("job %s on %s failed: %s", getattr(job, "id", "?"), getattr(job, "queueName", "?"), err))

    async def close(self) -> None:
        for w in self.workers:
            await w.close()
        self.cli.cleanup()
