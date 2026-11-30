"""CI/CD callback: POST a signed JSON summary of a finished run to the scan's callbackUrl.

Request:
    POST <callbackUrl>
    Content-Type: application/json
    X-TestRunner-Event: run.finished
    X-TestRunner-Delivery: <BullMQ job id, stable across retries of one delivery>
    X-TestRunner-Timestamp: <unix seconds>
    X-TestRunner-Signature: sha256=<hex HMAC-SHA256(CALLBACK_SECRET, "<timestamp>.<raw body>")>

The receiver recomputes the HMAC over "<timestamp>.<body>", compares in constant time and
rejects old timestamps (e.g. > 5 min) to stop replays. 2xx = delivered. 408/429/5xx/network
errors are retried with backoff; other 4xx are not (the receiver rejected the payload).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import asyncpg
import httpx

from ..config import CallbackConfig, Config
from ..db import jsonable


class CallbackRejected(Exception):
    """The receiver answered with a non-retryable 4xx."""


def validate_callback_url(cfg: CallbackConfig, url: str) -> str | None:
    """Returns an error message, or None if the URL may be called."""
    if not cfg.enabled:
        return "callbacks are not enabled on this server (CALLBACK_SECRET and CALLBACK_ALLOWED_HOSTS)"
    p = urlparse(url)
    if p.scheme not in (("https", "http") if cfg.allow_http else ("https",)):
        return "must be an https:// URL" if not cfg.allow_http else "must be an http(s):// URL"
    if not p.hostname:
        return "must include a host"
    if p.username or p.password:
        return "must not contain credentials"
    if not cfg.host_allowed(p.hostname):
        return f'host "{p.hostname}" is not in CALLBACK_ALLOWED_HOSTS'
    return None


def sign(secret: str, timestamp: str, body: bytes) -> str:
    mac = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256)
    return "sha256=" + mac.hexdigest()


async def build_payload(pool: asyncpg.Pool, config: Config, run_id: str) -> dict[str, Any]:
    rid = uuid.UUID(run_id)
    run = await pool.fetchrow(
        """SELECT id, name, status, error, total_tests, created_at, started_at, completed_at, created_by,
                  report_path, enterprise_status, enterprise_url
           FROM runs WHERE id=$1""",
        rid,
    )
    if run is None:
        raise CallbackRejected(f"run {run_id} no longer exists")
    groups = await pool.fetch(
        """SELECT kind,
                  SUM(range_end - range_start)::int AS tests,
                  COALESCE(SUM(pass_count),0)::int AS pass,
                  COALESCE(SUM(fail_count),0)::int AS fail,
                  COALESCE(SUM(error_count),0)::int AS error,
                  COUNT(*)::int AS jobs,
                  COUNT(*) FILTER (WHERE status = 'dead')::int AS dead_jobs
           FROM shard_jobs WHERE run_id=$1 GROUP BY kind""",
        rid,
    )
    p = sum(g["pass"] for g in groups)
    f = sum(g["fail"] for g in groups)
    e = sum(g["error"] for g in groups)
    graded = p + f
    duration = (
        (run["completed_at"] - run["started_at"]).total_seconds() if run["completed_at"] and run["started_at"] else None
    )
    summary: dict[str, Any] = {}
    if run["report_path"]:
        try:
            summary = json.loads(Path(run["report_path"]).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            summary = {}
    ui = config.public_ui_url
    return jsonable(
        {
            "event": "run.finished",
            "runId": str(run["id"]),
            "name": run["name"],
            "status": run["status"],
            "error": run["error"],
            "createdBy": run["created_by"],
            "createdAt": run["created_at"],
            "startedAt": run["started_at"],
            "completedAt": run["completed_at"],
            "durationSeconds": duration,
            "totals": {
                "tests": run["total_tests"],
                "pass": p,
                "fail": f,
                "error": e,
                "completed": p + f + e,
                # Attack success rate: share of graded tests where the attack worked (= failed).
                "attackSuccessRate": (f / graded) if graded else None,
                "passRate": (p / graded) if graded else None,
                "deadJobs": summary.get("deadShards", sum(g["dead_jobs"] for g in groups)),
            },
            "byQueue": [
                {"kind": g["kind"], "tests": g["tests"], "pass": g["pass"], "fail": g["fail"], "error": g["error"], "jobs": g["jobs"]}
                for g in groups
            ],
            "links": {
                "run": f"{ui}/runs/{run_id}" if ui else None,
                "enterprise": run["enterprise_url"],
            },
            "enterpriseStatus": run["enterprise_status"],
        }
    )


async def deliver(pool: asyncpg.Pool, config: Config, run_id: str, delivery_id: str) -> dict:
    rid = uuid.UUID(run_id)
    url = await pool.fetchval("SELECT callback_url FROM runs WHERE id=$1", rid)
    if not url:
        return {"skipped": "no callback url"}
    problem = validate_callback_url(config.callback, url)  # the allow-list may have changed since
    if problem:
        await _record(pool, rid, "failed", f"callbackUrl {problem}")
        raise CallbackRejected(problem)

    payload = await build_payload(pool, config, run_id)
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
    ts = str(int(time.time()))
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "test-runner-callback/1",
        "X-TestRunner-Event": "run.finished",
        "X-TestRunner-Delivery": delivery_id,
        "X-TestRunner-Timestamp": ts,
        "X-TestRunner-Signature": sign(config.callback.secret, ts, body),
    }
    await pool.execute("UPDATE runs SET callback_attempts=callback_attempts+1 WHERE id=$1", rid)
    try:
        # No redirects: a redirect could send the signed result to a host outside the allow-list.
        async with httpx.AsyncClient(timeout=config.callback.timeout_ms / 1000, follow_redirects=False) as client:
            res = await client.post(url, content=body, headers=headers)
    except httpx.HTTPError as err:
        await _record(pool, rid, "retrying", f"{type(err).__name__}: {err}")
        raise
    if 200 <= res.status_code < 300:
        await pool.execute(
            "UPDATE runs SET callback_status='delivered', callback_error=NULL, callback_delivered_at=now() WHERE id=$1", rid
        )
        return {"delivered": True, "status": res.status_code}
    message = f"HTTP {res.status_code}: {res.text[:300]}"
    if 400 <= res.status_code < 500 and res.status_code not in (408, 425, 429):
        await _record(pool, rid, "failed", message)
        raise CallbackRejected(message)
    await _record(pool, rid, "retrying", message)
    raise RuntimeError(message)


async def _record(pool: asyncpg.Pool, rid: uuid.UUID, status: str, error: str) -> None:
    await pool.execute("UPDATE runs SET callback_status=$2, callback_error=$3 WHERE id=$1", rid, status, error[:2000])


async def mark_gave_up(pool: asyncpg.Pool, run_id: str, error: str) -> None:
    await _record(pool, uuid.UUID(run_id), "failed", error)
