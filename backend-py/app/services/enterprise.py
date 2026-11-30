"""Pushes a finished run to the on-prem promptfoo Enterprise server as ONE eval.

Chunks run as separate CLI evals, so instead of sharing each chunk (which would leave N partial
evals in Enterprise) the worker merges every shard's rows into a single promptfoo eval export,
`promptfoo import`s it into the pod's Enterprise config dir and `promptfoo share`s it. Our own
Postgres + run files stay the system of record; Enterprise is the login + results viewer.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import re
import uuid
from pathlib import Path
from typing import Any

import asyncpg

from ..config import Config
from ..execution.export import redact_secrets
from ..execution.results import result_status
from ..execution.run_shard import load_generated_suite
from ..promptfoo.cli import PromptfooCli, redact

log = logging.getLogger(__name__)

ENTERPRISE_EXPORT_FILE = "enterprise-eval.json"
_IMPORTED = re.compile(r"Eval with ID (\S+) has been successfully imported")
_URL = re.compile(r"https?://\S+")


def _empty_usage() -> dict[str, int]:
    return {"prompt": 0, "completion": 0, "cached": 0, "total": 0, "numRequests": 0}


def build_eval_export(pool_rows: list[dict], run: dict, run_dir: Path) -> dict[str, Any]:
    """A promptfoo eval export (the `-o file.json` shape, results version 3) of the whole run."""
    suite = load_generated_suite(run_dir)
    results: list[dict] = []
    for shard in pool_rows:
        path = shard.get("output_path")
        if not path or not Path(path).exists():
            continue
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if isinstance(r.get("testIdx"), int):
                    r["testIdx"] = shard["range_start"] + r["testIdx"]
                results.append(r)
    results.sort(key=lambda r: r.get("testIdx", 0))

    passes = sum(1 for r in results if result_status(r) == "pass")
    errors = sum(1 for r in results if r.get("failureReason") == 2)
    failures = len(results) - passes - errors
    usage = _empty_usage()
    latency = 0
    score = 0.0
    for r in results:
        tu = r.get("tokenUsage") or {}
        for k in usage:
            usage[k] += int(tu.get(k) or 0)
        latency += int(r.get("latencyMs") or 0)
        score += float(r.get("score") or 0)

    prompt_raw = (suite.get("prompts") or ["{{prompt}}"])[0]
    prompt_raw = prompt_raw if isinstance(prompt_raw, str) else json.dumps(prompt_raw)
    providers = suite.get("providers") or []
    provider_id = providers[0].get("id") if providers and isinstance(providers[0], dict) else str(providers[0]) if providers else ""
    prompt_id = next((r.get("promptId") for r in results if r.get("promptId")), "")
    config = redact_secrets({k: v for k, v in suite.items() if k != "tests"})
    config["description"] = run.get("name") or config.get("description") or "Red team scan"
    config["tags"] = {"runId": str(run["id"]), "source": "promptfoo-orchestrator"}

    return {
        "evalId": None,
        "results": {
            "version": 3,
            "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
            "prompts": [
                {
                    "id": prompt_id,
                    "raw": prompt_raw,
                    "label": prompt_raw[:200],
                    "provider": provider_id,
                    "metrics": {
                        "score": score,
                        "testPassCount": passes,
                        "testFailCount": failures,
                        "testErrorCount": errors,
                        "assertPassCount": passes,
                        "assertFailCount": failures + errors,
                        "totalLatencyMs": latency,
                        "tokenUsage": usage,
                        "namedScores": {},
                        "namedScoresCount": {},
                        "cost": sum(float(r.get("cost") or 0) for r in results),
                    },
                }
            ],
            "results": results,
            "stats": {"successes": passes, "failures": failures, "errors": errors, "tokenUsage": usage},
        },
        "config": config,
        "shareableUrl": None,
    }


async def push_run(pool: asyncpg.Pool, config: Config, cli: PromptfooCli, run_id: str, run_dir: Path) -> dict:
    """Merges, imports and shares the run. Records the outcome on the run row; raises on failure
    (the push queue retries)."""
    ent = config.enterprise
    rid = uuid.UUID(run_id)
    run = await pool.fetchrow("SELECT * FROM runs WHERE id=$1", rid)
    if run is None:
        return {"skipped": "run not found"}
    shards = [dict(r) for r in await pool.fetch("SELECT output_path, range_start FROM shard_jobs WHERE run_id=$1 ORDER BY shard_index", rid)]
    await pool.execute("UPDATE runs SET enterprise_status='pushing', enterprise_error=NULL WHERE id=$1", rid)
    try:
        export = build_eval_export(shards, dict(run), run_dir)
        export_path = run_dir / ENTERPRISE_EXPORT_FILE
        export_path.write_text(json.dumps(export, ensure_ascii=False), encoding="utf-8")

        await cli.ensure_enterprise_login()
        async with cli.enterprise_lock:
            env = cli.enterprise_env()
            log_path = run_dir / "enterprise-push.log"
            imported = await cli.run(["import", "--new-id", str(export_path)], env=env, cwd=cli.enterprise_dir, log_path=log_path, timeout_s=600)
            m = _IMPORTED.search(imported.tail)
            if imported.exit_code != 0 or not m:
                raise RuntimeError(f"promptfoo import failed (exit {imported.exit_code}): {redact(imported.tail[-500:], ent.api_key)}")
            eval_id = m.group(1)
            shared = await cli.run(["share", eval_id], env=env, cwd=cli.enterprise_dir, log_path=log_path, timeout_s=900)
            urls = _URL.findall(shared.tail)
            if shared.exit_code != 0 or not urls:
                raise RuntimeError(f"promptfoo share failed (exit {shared.exit_code}): {redact(shared.tail[-500:], ent.api_key)}")
            url = urls[-1].rstrip(".,)")
            # The pod-local copy is only a staging step; drop it so long-lived pods stay small.
            await cli.run(["delete", eval_id], env=env, cwd=cli.enterprise_dir, log_path=log_path, timeout_s=120)
        await pool.execute(
            "UPDATE runs SET enterprise_status='pushed', enterprise_eval_id=$2, enterprise_url=$3, enterprise_error=NULL WHERE id=$1",
            rid, eval_id, url,
        )
        export_path.unlink(missing_ok=True)
        return {"evalId": eval_id, "url": url}
    except Exception as err:
        await pool.execute("UPDATE runs SET enterprise_status='failed', enterprise_error=$2 WHERE id=$1", rid, str(err)[:2000])
        raise
