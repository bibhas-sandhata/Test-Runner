"""/admin/queue -- queue counts, live board, job browser, pause/resume/clean/obliterate."""

from __future__ import annotations

import json
import os
from typing import Any

from fastapi import APIRouter, Request

from ..execution.results import read_shard_output_counts
from ..queues import Queues
from ..services.runs import HttpError
from .validation import Query, QueueCleanBody, validate, validate_empty_body

JOB_STATES = ("waiting", "active", "completed", "failed", "delayed", "paused")


async def _body(request: Request) -> Any:
    raw = await request.body()
    return json.loads(raw) if raw else None


def _job_dict(job: Any) -> dict:
    return {
        "id": job.id or "",
        "name": job.name,
        "data": job.data,
        "progress": job.progress,
        "attemptsMade": job.attemptsMade,
        "attempts": job.opts.get("attempts", 1),
        "timestamp": job.timestamp,
        "processedOn": job.processedOn or None,
        "finishedOn": job.finishedOn or None,
        "delay": job.opts.get("delay", 0),
        "failedReason": job.failedReason or None,
        "stacktrace": job.stacktrace if getattr(job, "stacktrace", None) else [],
        "returnvalue": job.returnvalue,
    }


def create_admin_queue_router(q: Queues) -> APIRouter:
    r = APIRouter(prefix="/admin/queue")
    queues = q.by_name()

    def resolve(name: str):
        queue = queues.get(name)
        if queue is None:
            raise HttpError(404, f'unknown queue "{name}". Known queues: {", ".join(queues)}')
        return queue

    async def summarize(queue) -> dict:
        return {"name": queue.name, "counts": await queue.getJobCounts(*JOB_STATES), "paused": await queue.isPaused()}

    @r.get("")
    async def names(request: Request):
        Query(request.query_params).done()
        return {"queues": list(queues)}

    @r.get("/live")
    async def live(request: Request):
        Query(request.query_params).done()
        summaries = [await summarize(x) for x in q.all()]
        active_shards = []
        for queue in q.execution:
            for job in await queue.getJobs(["active"], 0, -1, True):
                d = job.data or {}
                progress = job.progress
                if isinstance(progress, dict) and isinstance(progress.get("completed"), int):
                    counts = {"pass": progress.get("pass", 0), "fail": progress.get("fail", 0), "error": 0, "total": progress["completed"]}
                else:
                    counts = read_shard_output_counts(os.path.join(d.get("runDir", ""), f"shard-{d.get('shardIndex')}.jsonl"))
                active_shards.append(
                    {
                        "jobId": job.id or "",
                        "queue": queue.name,
                        "kind": d.get("kind") or "single",
                        "runId": d.get("runId"),
                        "shardIndex": d.get("shardIndex"),
                        "rangeStart": d.get("rangeStart"),
                        "rangeEnd": d.get("rangeEnd"),
                        "testCount": max(0, (d.get("rangeEnd") or 0) - (d.get("rangeStart") or 0)),
                        "attemptsMade": job.attemptsMade,
                        "attempts": job.opts.get("attempts", 1),
                        "queuedAt": job.timestamp,
                        "delay": job.delay,
                        "startedAt": job.processedOn or None,
                        "finishedAt": job.finishedOn or None,
                        **counts,
                        "data": d,
                        "opts": job.opts,
                    }
                )
        active_generations = []
        for job in await q.generate.getJobs(["active"], 0, -1, True):
            d = job.data or {}
            active_generations.append(
                {
                    "jobId": job.id or "",
                    "runId": d.get("runId"),
                    "sourceConfigPath": f"{d.get('runDir')}/redteam-source.json",
                    "attemptsMade": job.attemptsMade,
                    "attempts": job.opts.get("attempts", 1),
                    "queuedAt": job.timestamp,
                    "delay": job.delay,
                    "startedAt": job.processedOn or None,
                    "finishedAt": job.finishedOn or None,
                    "data": d,
                    "opts": job.opts,
                }
            )
        return {"queues": summaries, "activeShards": active_shards, "activeGenerations": active_generations}

    @r.get("/{name}/counts")
    async def counts(name: str, request: Request):
        Query(request.query_params).done()
        queue = resolve(name)
        return {"name": name, "counts": await queue.getJobCounts(*JOB_STATES), "paused": await queue.isPaused()}

    @r.get("/{name}/jobs")
    async def jobs(name: str, request: Request):
        queue = resolve(name)
        qs = Query(request.query_params)
        state = qs.enum("state", JOB_STATES, "waiting")
        limit = qs.int("limit", 1, 100, 25)
        offset = qs.int("offset", 0, 2**53, 0)
        text = qs.text("q") or ""
        qs.done()
        counts_ = await queue.getJobCounts(*JOB_STATES)
        paused = await queue.isPaused()
        if text:
            job = await queue.getJob(text)
            in_state = job is not None and (await job.getState()) == state
            found = [job] if in_state else []
            total = len(found)
        else:
            found = await queue.getJobs([state], offset, offset + limit - 1, False)
            total = counts_.get(state, 0)
        return {
            "name": name, "state": state, "counts": counts_, "paused": paused, "total": total,
            "limit": limit, "offset": offset, "jobs": [_job_dict(j) for j in found if j],
        }

    @r.post("/{name}/pause")
    async def pause(name: str, request: Request):
        Query(request.query_params).done()
        validate_empty_body(await _body(request))
        await resolve(name).pause()
        return {"paused": True}

    @r.post("/{name}/resume")
    async def resume(name: str, request: Request):
        Query(request.query_params).done()
        validate_empty_body(await _body(request))
        await resolve(name).resume()
        return {"paused": False}

    @r.post("/{name}/obliterate")
    async def obliterate(name: str, request: Request):
        Query(request.query_params).done()
        validate_empty_body(await _body(request))
        queue = resolve(name)
        was_paused = await queue.isPaused()
        if not was_paused:
            await queue.pause()
        await queue.obliterate(True)
        if not was_paused:
            await queue.resume()
        return {"obliterated": True, "counts": await queue.getJobCounts(*JOB_STATES)}

    @r.post("/{name}/clean")
    async def clean(name: str, request: Request):
        queue = resolve(name)
        Query(request.query_params).done()
        b = validate(QueueCleanBody, await _body(request) or {})
        removed = await queue.clean(b.grace, b.limit, b.status)
        return {"removed": len(removed or []), "status": b.status}

    return r
