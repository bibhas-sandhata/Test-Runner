"""Run aggregation once every shard has finished."""

from __future__ import annotations

import json
import logging
import os
import uuid
from pathlib import Path

import asyncpg

from ..queues import Queues

log = logging.getLogger(__name__)


def _merge_shard_outputs(shards: list[dict], run_dir: Path, run_id: str) -> str:
    """Concatenates shard outputs into merged.jsonl and writes summary.json; returns its path."""
    merged = run_dir / "merged.jsonl"
    p = f = e = 0
    with open(merged, "w", encoding="utf-8") as out:
        for s in shards:
            p += s["pass_count"] or 0
            f += s["fail_count"] or 0
            e += s["error_count"] or 0
            if not s["output_path"]:
                continue
            try:
                content = Path(s["output_path"]).read_text(encoding="utf-8")
            except FileNotFoundError:
                continue
            if content:
                out.write(content if content.endswith("\n") else content + "\n")
    graded = p + f + e
    summary = {
        "runId": run_id,
        "totalShards": len(shards),
        "deadShards": sum(1 for s in shards if s["status"] == "dead"),
        "pass": p,
        "fail": f,
        "error": e,
        "passRate": p / graded if graded else None,
        "mergedResultsPath": str(merged),
    }
    path = run_dir / "summary.json"
    path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return str(path)


async def maybe_finalize_run(pool: asyncpg.Pool, queues: Queues, push_enabled: bool, run_dir: Path, run_id: str) -> None:
    rid = uuid.UUID(run_id)
    statuses = await pool.fetch("SELECT status FROM shard_jobs WHERE run_id=$1", rid)
    if not statuses or not all(r["status"] in ("done", "dead", "cancelled") for r in statuses):
        return
    # Optimistic claim: only one worker aggregates, and a cancelled run is left alone.
    if await pool.fetchval("UPDATE runs SET status='aggregating' WHERE id=$1 AND status='running' RETURNING id", rid) is None:
        return
    has_dead = any(r["status"] == "dead" for r in statuses)
    try:
        shards = [
            dict(r)
            for r in await pool.fetch(
                """SELECT output_path, pass_count, fail_count, error_count, status
                   FROM shard_jobs WHERE run_id=$1 ORDER BY shard_index""",
                rid,
            )
        ]
        report = _merge_shard_outputs(shards, run_dir, run_id)
        await pool.execute(
            "UPDATE runs SET status=$2, completed_at=now(), report_path=$3, enterprise_status=$4 WHERE id=$1",
            rid,
            "complete_with_failures" if has_dead else "complete",
            report,
            "pending" if push_enabled else None,
        )
    except Exception as err:  # noqa: BLE001
        log.exception("aggregation failed for run %s", run_id)
        await pool.execute(
            "UPDATE runs SET status='failed', error=$2, completed_at=now() WHERE id=$1", rid, f"aggregation failed: {err}"
        )
        await enqueue_callback(pool, queues, run_id)
        return
    if push_enabled:
        await enqueue_push(queues, run_id, str(run_dir))
    await enqueue_callback(pool, queues, run_id)


async def enqueue_push(queues: Queues, run_id: str, run_dir: str) -> None:
    import time

    await queues.push.add(
        "push",
        {"runId": run_id, "runDir": run_dir},
        {
            # One push per completion (a retried run that completes again is pushed again).
            "jobId": f"push_{run_id}_{int(time.time())}",
            "attempts": 5,
            "backoff": {"type": "exponential", "delay": 60_000, "jitter": 0.5},
            "removeOnComplete": 1000,
            "removeOnFail": False,
        },
    )


async def enqueue_callback(pool: asyncpg.Pool, queues: Queues, run_id: str) -> bool:
    """Queues the CI/CD callback for a finished run, if the scan asked for one. Never raises:
    a callback problem must not fail the run itself (it is recorded on the run instead)."""
    import time

    try:
        url = await pool.fetchval(
            "UPDATE runs SET callback_status='pending', callback_error=NULL WHERE id=$1 AND callback_url IS NOT NULL RETURNING callback_url",
            uuid.UUID(run_id),
        )
        if not url:
            return False
        await queues.callback.add(
            "callback",
            {"runId": run_id},
            {
                # One delivery per finish (a retried run that finishes again calls back again).
                "jobId": f"callback_{run_id}_{int(time.time() * 1000)}",
                "attempts": int(os.environ.get("CALLBACK_MAX_ATTEMPTS", "6") or 6),
                "backoff": {"type": "exponential", "delay": 30_000, "jitter": 0.5},
                "removeOnComplete": 1000,
                "removeOnFail": False,
            },
        )
        return True
    except Exception:  # noqa: BLE001
        log.exception("could not queue callback for run %s", run_id)
        return False
