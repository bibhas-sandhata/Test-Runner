"""/runs routes -- same paths, query strings and response shapes as the Node backend."""

from __future__ import annotations

import datetime as dt
import json
import math
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..cache import TTL, cache_key
from ..execution.export import build_export, redact_secrets, to_export_row
from ..redteam.build_config import CUSTOM_PROVIDER_EXTENSIONS
from ..redteam.catalog import list_plugins, list_strategies
from ..services import runs as svc
from ..services.runs import FINISHED_STATUSES, SOURCE_CONFIG_FILE, Deps, HttpError, run_dir_for
from ..services.callback import validate_callback_url
from ..workers.finalize import enqueue_callback, enqueue_push
from .validation import EXPORT_FORMATS, Query, ScanBody, run_id_param, validate, validate_empty_body


async def _json_body(request: Request) -> Any:
    raw = await request.body()
    if not raw:
        return None
    try:
        return json.loads(raw)
    except ValueError:
        raise HttpError(400, "Invalid body -- body: malformed JSON") from None


def _no_query(request: Request) -> None:
    Query(request.query_params).done()


def _cached(value: Any, hit: bool) -> JSONResponse:
    return JSONResponse(value, headers={"X-Cache": "HIT" if hit else "MISS"})


def parse_scan_input(body: Any, deps: Deps) -> dict:
    """Validates POST /runs and maps it to the scan dict. `maxConcurrency` caps the scan's
    parallel LLM calls: generation uses it directly; execution splits it across the shards
    one worker runs at once."""
    config = deps.config
    b = validate(ScanBody, body)
    if b.maxConcurrency:
        per_shard = max(1, math.ceil(b.maxConcurrency / config.shard_worker_concurrency))
    else:
        per_shard = b.perShardConcurrency or config.default_per_shard_concurrency
    if b.callbackUrl:
        problem = validate_callback_url(config.callback, b.callbackUrl)
        if problem:
            raise HttpError(400, f"Invalid body -- callbackUrl: {problem}")
    data = b.model_dump(exclude_none=True)
    target = data["target"]
    return {
        "name": b.name or None,
        "target": target,
        "grader": data.get("grader"),
        "prompt": b.prompt,
        "purpose": b.purpose,
        "plugins": b.plugins,
        "strategies": data["strategies"],
        "languages": b.languages,
        "numTests": b.numTests,
        "customPolicy": b.customPolicy,
        "autoRun": b.autoRun,
        "testCases": data.get("testCases"),
        "callbackUrl": b.callbackUrl,
        "tuning": {
            "shardSize": b.shardSize or config.default_shard_size,
            "perShardConcurrency": per_shard,
            "maxConcurrency": b.maxConcurrency,
            "maxAttemptsPerShard": b.maxAttemptsPerShard or config.default_max_attempts_per_shard,
            "shardTimeoutMs": b.shardTimeoutMs or config.default_shard_timeout_ms,
            "maxWorkers": b.maxWorkers,
        },
    }


def _read_source(deps: Deps, run_id: str) -> dict | None:
    try:
        return json.loads((run_dir_for(deps.config, run_id) / SOURCE_CONFIG_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def create_runs_router(deps: Deps) -> APIRouter:
    r = APIRouter(prefix="/runs")
    pool = deps.pool

    # Catalog first, so "/catalog" is never captured by "/{id}".
    @r.get("/catalog/plugins")
    async def catalog_plugins(request: Request):
        _no_query(request)
        value, hit = await deps.cache.get_or_set("catalog:plugins", TTL.catalog, lambda: list_plugins(deps.config))
        return _cached({"plugins": value}, hit)

    @r.get("/catalog/strategies")
    async def catalog_strategies(request: Request):
        _no_query(request)
        value, hit = await deps.cache.get_or_set("catalog:strategies", TTL.catalog, list_strategies)
        return _cached({"strategies": value}, hit)

    @r.get("/catalog/custom-providers")
    async def catalog_custom(request: Request):
        _no_query(request)
        d = deps.config.custom_providers_dir
        try:
            names = sorted(
                n for n in os.listdir(d)
                if os.path.isfile(os.path.join(d, n)) and os.path.splitext(n)[1].lower() in CUSTOM_PROVIDER_EXTENSIONS
            )
        except OSError:
            names = []
        return {"scripts": names, "directory": d}

    @r.post("", status_code=201)
    async def create(request: Request):
        _no_query(request)
        body = await _json_body(request)
        scan = parse_scan_input(body, deps)
        result = await svc.create_scan(deps, scan, body, getattr(request.state, "user", None))
        return JSONResponse(result, status_code=201)

    @r.get("")
    async def list_(request: Request):
        q = Query(request.query_params)
        limit = q.int("limit", 1, 100, 20)
        offset = q.int("offset", 0, 2**53, 0)
        status_raw = q.text("status")
        text = q.text("q")
        q.done()
        status = [s.strip() for s in status_raw.split(",") if s.strip()] if status_raw else None
        res = await svc.list_runs(pool, limit=limit, offset=offset, status=status, q=text)
        return {**res, "limit": limit, "offset": offset}

    @r.get("/{id}")
    async def get_one(id: str, request: Request):
        _no_query(request)
        rid = run_id_param(id)
        result = await svc.get_run(pool, rid)
        if result is None:
            raise HttpError(404, "run not found")
        run = result["run"]
        # Runs created before scan_config was stored: recover languages/custom policy from the source config.
        if not run.get("scan_config"):
            rt = (_read_source(deps, rid) or {}).get("redteam") or {}
            policy = next((p.get("config", {}).get("policy") for p in rt.get("plugins") or [] if isinstance(p, dict) and p.get("id") == "policy"), None)
            lang = rt.get("language")
            run["languages"] = lang if isinstance(lang, list) else [lang] if lang else []
            run["custom_policy"] = policy if isinstance(policy, str) else None
        return result

    @r.post("/{id}/start")
    async def start(id: str, request: Request):
        _no_query(request)
        validate_empty_body(await _json_body(request))
        return await svc.start_execution(deps, run_id_param(id))

    @r.post("/{id}/cancel")
    async def cancel(id: str, request: Request):
        _no_query(request)
        validate_empty_body(await _json_body(request))
        return await svc.cancel_run(deps, run_id_param(id))

    @r.post("/{id}/retry-failed")
    async def retry_failed(id: str, request: Request):
        _no_query(request)
        validate_empty_body(await _json_body(request))
        return await svc.retry_failed_shards(deps, run_id_param(id))

    @r.post("/{id}/push-enterprise")
    async def push_enterprise(id: str, request: Request):
        """Re-push a finished run to the on-prem Enterprise server (e.g. after a failed push)."""
        _no_query(request)
        validate_empty_body(await _json_body(request))
        rid = run_id_param(id)
        ent = deps.config.enterprise
        if not ent.enabled:
            raise HttpError(409, "Enterprise push is not configured (PROMPTFOO_API_KEY / PROMPTFOO_CLOUD_API_URL)")
        result = await svc.get_run(pool, rid)
        if result is None:
            raise HttpError(404, "run not found")
        if result["run"]["status"] not in ("complete", "complete_with_failures"):
            raise HttpError(409, f"run is '{result['run']['status']}', only finished runs can be pushed")
        await pool.execute("UPDATE runs SET enterprise_status='pending', enterprise_error=NULL WHERE id=$1::uuid", rid)
        await enqueue_push(deps.queues, rid, str(run_dir_for(deps.config, rid)))
        return {"queued": True}

    @r.post("/{id}/callback")
    async def resend_callback(id: str, request: Request):
        """Re-sends the CI/CD callback of a finished run (e.g. after the receiver was down)."""
        _no_query(request)
        validate_empty_body(await _json_body(request))
        rid = run_id_param(id)
        rec = await pool.fetchrow("SELECT status, callback_url FROM runs WHERE id=$1::uuid", rid)
        if rec is None:
            raise HttpError(404, "run not found")
        if not rec["callback_url"]:
            raise HttpError(409, "this run has no callbackUrl")
        if rec["status"] not in FINISHED_STATUSES:
            raise HttpError(409, f"run is '{rec['status']}', the callback is sent when it finishes")
        problem = validate_callback_url(deps.config.callback, rec["callback_url"])
        if problem:
            raise HttpError(409, f"callbackUrl {problem}")
        await enqueue_callback(pool, deps.queues, rid)
        return {"queued": True}

    @r.get("/{id}/testcases")
    async def testcases(id: str, request: Request):
        q = Query(request.query_params)
        opts = {
            "limit": q.int("limit", 1, 500, 50),
            "offset": q.int("offset", 0, 2**53, 0),
            "q": q.text("q"),
            "plugin": q.text("plugin"),
            "strategy": q.text("strategy"),
            "language": q.text("language"),
            "severity": q.text("severity"),
        }
        q.done()
        rid = run_id_param(id)
        run = await svc.get_run(pool, rid)
        if run is None:
            raise HttpError(404, "run not found")
        generated = run["run"]["status"] != "generating" and (run["run"]["total_tests"] or 0) > 0
        if generated:
            result, hit = await deps.cache.get_or_set(f"testcases:{rid}:{cache_key(opts)}", TTL.test_cases, lambda: svc.get_test_cases(deps, rid, opts))
        else:
            result, hit = await svc.get_test_cases(deps, rid, opts), False
        if result is None:
            raise HttpError(404, "run not found")
        return _cached({"runId": rid, **result, "limit": opts["limit"], "offset": opts["offset"]}, hit)

    @r.get("/{id}/generate/log")
    async def generate_log(id: str, request: Request):
        _no_query(request)
        path = run_dir_for(deps.config, run_id_param(id)) / "redteam-generate.log"
        return {"log": path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""}

    @r.get("/{id}/shards")
    async def shards(id: str, request: Request):
        q = Query(request.query_params)
        limit = q.int("limit", 1, 100, 25)
        offset = q.int("offset", 0, 2**53, 0)
        q.done()
        rid = run_id_param(id)
        result = await svc.get_shards(pool, rid, limit=limit, offset=offset)
        if result is None:
            raise HttpError(404, "run not found")
        return {"runId": rid, **result, "limit": limit, "offset": offset}

    @r.get("/{id}/shards/{shard_index}/log")
    async def shard_log(id: str, shard_index: str, request: Request):
        _no_query(request)
        rid = run_id_param(id)
        if not shard_index.isdigit():
            raise HttpError(400, "Invalid query -- shardIndex: must be a whole number")
        path = run_dir_for(deps.config, rid) / f"shard-{int(shard_index)}.log"
        return {"log": path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""}

    @r.get("/{id}/results")
    async def results(id: str, request: Request):
        q = Query(request.query_params)
        limit = q.int("limit", 1, 1000, 100)
        offset = q.int("offset", 0, 2**53, 0)
        status = q.enum("status", ("pass", "fail"), None)
        text = q.text("q")
        shard_index = q.int("shardIndex", 0, 2**31, None)
        q.done()
        rid = run_id_param(id)
        run = await svc.get_run(pool, rid)
        if run is None:
            raise HttpError(404, "run not found")

        async def load():
            return await svc.get_results(pool, rid, status=status, q=text, limit=limit, offset=offset, shard_index=shard_index)

        if run["run"]["status"] in FINISHED_STATUSES:
            key = f"results:{rid}:{run['run'].get('completed_at')}:{cache_key({'s': status, 'q': text, 'l': limit, 'o': offset, 'i': shard_index})}"
            result, hit = await deps.cache.get_or_set(key, TTL.finished_results, load)
        else:
            result, hit = await load(), False
        if result is None:
            raise HttpError(404, "run not found")
        return _cached({"runId": rid, **result, "limit": limit, "offset": offset}, hit)

    @r.get("/{id}/export")
    async def export(id: str, request: Request):
        q = Query(request.query_params)
        fmt = q.enum("format", EXPORT_FORMATS, "csv")
        status = q.enum("status", ("pass", "fail"), None)
        text = q.text("q")
        q.done()
        rid = run_id_param(id)
        run_res = await svc.get_run(pool, rid)
        if run_res is None:
            raise HttpError(404, "run not found")
        run = run_res["run"]
        res = await svc.get_results(pool, rid, status=status, q=text, limit=2**53, offset=0)
        rows = [to_export_row(x) for x in (res or {}).get("results", [])]

        target = run.get("target")
        if not target or (target.get("type") == "provider" and target.get("providerId") == "default"):
            target_label = "Org Azure deployment"
        elif target.get("type") == "provider":
            target_label = target["providerId"]
        elif target.get("type") == "custom":
            target_label = f"script {target.get('script')}"
        else:
            target_label = f"{target.get('type')} {target.get('url')}"

        source = _read_source(deps, rid) or {}
        rt = source.get("redteam") or {}

        def show(v: Any) -> str:
            if v is None or v == "":
                return "—"
            return v if isinstance(v, str) else json.dumps(redact_secrets(v), indent=2, ensure_ascii=False)

        lang = rt.get("language")
        cfg = [
            {"section": "Target", "key": "Type", "value": show((target or {}).get("type", "provider"))},
            {"section": "Target", "key": "Provider", "value": target_label},
            {"section": "Target", "key": "Provider config", "value": show(((source.get("targets") or [{}])[0] or {}).get("config") or target)},
            {"section": "Grader", "key": "Provider", "value": show((rt.get("provider") or {}).get("id") or (run.get("grader") or {}).get("providerId") or "Org Azure deployment")},
            {"section": "Grader", "key": "Provider config", "value": show((rt.get("provider") or {}).get("config"))},
            {"section": "Red team", "key": "Purpose", "value": show(rt.get("purpose") or run.get("purpose"))},
            {"section": "Red team", "key": "Test cases per plugin", "value": show(rt.get("numTests") or run.get("num_tests"))},
            {"section": "Red team", "key": "Languages", "value": show(", ".join(lang) if isinstance(lang, list) else lang)},
        ]
        for p in rt.get("plugins") or run.get("plugins") or []:
            pid = p if isinstance(p, str) else p.get("id")
            pcfg = None if isinstance(p, str) else p.get("config")
            cfg.append({"section": "Plugin", "key": str(pid), "value": show((pcfg or {}).get("policy")) if pid == "policy" else show(pcfg) if pcfg else "enabled"})
        for s in rt.get("strategies") or run.get("strategies") or []:
            sid = s if isinstance(s, str) else s.get("id")
            scfg = None if isinstance(s, str) else s.get("config")
            cfg.append({"section": "Strategy", "key": str(sid), "value": show(scfg) if scfg else "enabled"})
        cfg += [
            {"section": "Execution", "key": "Shard size", "value": show(run.get("shard_size"))},
            {"section": "Execution", "key": "Per-shard concurrency", "value": show(run.get("per_shard_concurrency"))},
            {"section": "Execution", "key": "Max attempts per shard", "value": show(run.get("max_attempts_per_shard"))},
            {"section": "Execution", "key": "Shard timeout (ms)", "value": show(run.get("shard_timeout_ms"))},
            {"section": "Execution", "key": "Max workers", "value": show(run.get("max_workers") or "no limit")},
            {"section": "Execution", "key": "Auto-run after generation", "value": show(run.get("auto_run"))},
            {"section": "Prompt", "key": "Target prompt", "value": show(run.get("prompt"))},
        ]
        stats = (res or {}).get("stats") or {}
        meta = {
            "runId": run["id"],
            "status": run["status"],
            "config": cfg,
            "name": run.get("name") or run.get("purpose") or "Untitled scan",
            "target": target_label,
            "grader": (run.get("grader") or {}).get("providerId") or "Org Azure deployment",
            "createdAt": run["created_at"],
            "completedAt": run.get("completed_at"),
            "filters": {"status": status, "q": text},
            "stats": {"pass": stats.get("pass", 0), "fail": stats.get("fail", 0), "total": stats.get("pass", 0) + stats.get("fail", 0)},
            "enterpriseUrl": run.get("enterprise_url"),
        }
        return await build_export(fmt, meta, rows)

    @r.get("/{id}/report")
    async def report(id: str, request: Request):
        _no_query(request)
        result = await svc.get_report(pool, run_id_param(id))
        if result is None:
            raise HttpError(404, "run not found")
        return JSONResponse(result, status_code=200 if result.get("summary") else 202)

    return r
