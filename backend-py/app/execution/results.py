"""Paginated, filterable reads over shard result files (jsonl, one EvaluateResult per line).

Each file gets an incremental line index (byte offset, length, pass/fail) that is extended as
the file grows, so paging through a large run never re-parses rows it has already seen."""

from __future__ import annotations

import json
import os
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any

MAX_CACHED_FILES = 1000
MAX_CACHED_SEARCHES = 4


def result_status(row: dict[str, Any]) -> str:
    """PASS or FAIL only. failureReason 1 (assert) / 2 (provider or grader threw) are FAIL;
    'error' is reserved for execution-level problems tracked on shards/runs (always 0 here)."""
    if row.get("failureReason") in (1, 2):
        return "fail"
    grading = row.get("gradingResult")
    grading_pass = grading.get("pass") if isinstance(grading, dict) else None
    return "pass" if row.get("success") is True or grading_pass is True else "fail"


@dataclass
class _Line:
    start: int
    length: int
    status: str


@dataclass
class _FileIndex:
    identity: tuple
    read_offset: int = 0
    pending: bytes = b""
    pending_offset: int = 0
    lines: list[_Line] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=lambda: {"pass": 0, "fail": 0, "error": 0, "total": 0})
    latency_sum: float = 0
    latency_count: int = 0


@dataclass
class _SearchIndex:
    identity: tuple
    indexed: int = 0
    matches: list[int] = field(default_factory=list)


_lock = threading.Lock()
_files: "OrderedDict[str, _FileIndex]" = OrderedDict()
_searches: "OrderedDict[str, dict[str, _SearchIndex]]" = OrderedDict()


def _index_line(raw: bytes, start: int, index: _FileIndex) -> None:
    try:
        value = json.loads(raw)
    except ValueError:
        return
    if not isinstance(value, dict):
        return
    status = result_status(value)
    index.lines.append(_Line(start, len(raw), status))
    index.counts[status] += 1
    index.counts["total"] += 1
    latency = value.get("latencyMs")
    if isinstance(latency, (int, float)) and latency > 0:
        index.latency_sum += latency
        index.latency_count += 1


def _file_index(path: str) -> _FileIndex:
    st = os.stat(path)
    identity = (st.st_dev, st.st_ino)
    with _lock:
        index = _files.get(path)
    if index is None or index.identity != identity or st.st_size < index.read_offset:
        index = _FileIndex(identity=identity)
    if st.st_size > index.read_offset:
        with open(path, "rb") as f:
            f.seek(index.read_offset)
            data = index.pending + f.read(st.st_size - index.read_offset)
        base = index.pending_offset
        line_start = 0
        while True:
            nl = data.find(b"\n", line_start)
            if nl < 0:
                break
            _index_line(data[line_start:nl], base + line_start, index)
            line_start = nl + 1
        index.pending = data[line_start:]
        index.pending_offset = base + line_start
        index.read_offset = st.st_size
    with _lock:
        _files[path] = index
        _files.move_to_end(path)
        while len(_files) > MAX_CACHED_FILES:
            _files.popitem(last=False)
    return index


def read_shard_output_counts(path: str) -> dict[str, int]:
    try:
        return dict(_file_index(path).counts)
    except FileNotFoundError:
        with _lock:
            _files.pop(path, None)
        return {"pass": 0, "fail": 0, "error": 0, "total": 0}


def _search_matches(path: str, index: _FileIndex, query: str) -> list[_Line]:
    with _lock:
        per_query = _searches.setdefault(query, {})
        _searches.move_to_end(query)
        while len(_searches) > MAX_CACHED_SEARCHES:
            _searches.popitem(last=False)
        s = per_query.get(path)
        if s is None or s.identity != index.identity or s.indexed > len(index.lines):
            s = _SearchIndex(identity=index.identity)
            per_query[path] = s
    if s.indexed < len(index.lines):
        with open(path, "rb") as f:
            for i in range(s.indexed, len(index.lines)):
                line = index.lines[i]
                f.seek(line.start)
                if query in f.read(line.length).decode("utf-8", errors="replace").lower():
                    s.matches.append(i)
        s.indexed = len(index.lines)
    return [index.lines[i] for i in s.matches if i < len(index.lines)]


def read_paginated_results(
    files: list[tuple[str, int | None]],
    status: str | None,
    offset: int,
    limit: int,
    query: str | None = None,
) -> dict[str, Any]:
    """`files` = [(path, testIndexOffset)]. Returns {results, totalMatching, stats}; stats are
    run-wide (unfiltered) across every file, for the results header."""
    q = (query or "").strip().lower() or None
    totals = {"pass": 0, "fail": 0, "error": 0, "total": 0}
    latency_sum = 0.0
    latency_count = 0
    total_matching = 0
    selected: list[tuple[str, _Line, int | None]] = []

    for path, test_offset in files:
        try:
            index = _file_index(path)
        except FileNotFoundError:
            with _lock:
                _files.pop(path, None)
            continue
        for k in totals:
            totals[k] += index.counts[k]
        latency_sum += index.latency_sum
        latency_count += index.latency_count

        lines = _search_matches(path, index, q) if q else index.lines
        for line in lines:
            if status in ("pass", "fail", "error") and line.status != status:
                continue
            if total_matching >= offset and len(selected) < limit:
                selected.append((path, line, test_offset))
            total_matching += 1

    results: list[dict[str, Any]] = []
    handles: dict[str, Any] = {}
    try:
        for path, line, test_offset in selected:
            f = handles.get(path) or handles.setdefault(path, open(path, "rb"))
            f.seek(line.start)
            row = json.loads(f.read(line.length))
            if test_offset is not None and isinstance(row.get("testIdx"), int):
                row = {**row, "globalTestIdx": test_offset + row["testIdx"]}
            results.append(row)
    finally:
        for f in handles.values():
            f.close()

    return {
        "results": results,
        "totalMatching": total_matching,
        "stats": {
            **totals,
            "avgLatencyMs": round(latency_sum / latency_count) if latency_count else None,
        },
    }
