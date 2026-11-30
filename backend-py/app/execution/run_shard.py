"""Executes one shard (a contiguous slice of the run's suite.json) with the promptfoo CLI.

- Idempotent at test level: every finished test lands in a checkpoint as it completes (via the
  eval hook). When the shard runs again (BullMQ retry, crashed worker, "retry failed shards",
  rate-limit requeue) tests that already have a verdict are reused, never re-sent.
- Transient provider errors (429/5xx/timeouts) are retried per test in rounds with backoff and
  jitter, up to TEST_RETRY_ROUNDS, so a rate limit never shows up as a FAIL.
- If the first tests all fail with the same PERMANENT error (bad credentials, invalid request),
  the shard stops with PermanentShardError.
- If tests still hit rate limits after every round, RateLimitedShard is raised so the worker can
  pause the queue (worker.rateLimit) and put the job back without spending an attempt.

Results are written as jsonl in promptfoo's EvaluateResult shape; `testIdx` is local to the
shard (the results reader adds range_start to get the global index).
"""

from __future__ import annotations

import asyncio
import copy
import datetime as dt
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

from ..config import Config
from ..errors import backoff_ms, classify_error, is_rate_limit
from ..promptfoo.cli import EXIT_TESTS_FAILED, CliCancelled, CliTimeout, PromptfooCli

SUITE_FILE = "suite.json"
Row = dict[str, Any]

_suite_cache: dict[str, tuple[int, dict]] = {}
_MAX_CACHED_SUITES = 8


class PermanentShardError(Exception):
    """Every test so far failed with the same non-retryable provider error."""


class RateLimitedShard(Exception):
    """Tests are still rate-limited after every retry round."""


class ShardCancelled(Exception):
    pass


def load_generated_suite(run_dir: str | Path) -> dict:
    """Parsed suite.json, cached per process by path + mtime."""
    path = str(Path(run_dir) / SUITE_FILE)
    mtime = Path(path).stat().st_mtime_ns
    cached = _suite_cache.get(path)
    if cached and cached[0] == mtime:
        return cached[1]
    suite = json.loads(Path(path).read_text(encoding="utf-8"))
    _suite_cache[path] = (mtime, suite)
    if len(_suite_cache) > _MAX_CACHED_SUITES:
        _suite_cache.pop(next(iter(_suite_cache)))
    return suite


def checkpoint_path_for(output_path: str | Path) -> Path:
    return Path(f"{output_path}.checkpoint")


def _row_error(r: Row) -> str:
    resp = r.get("response") or {}
    return str(resp.get("error") or r.get("error") or "")


def _is_error_row(r: Row) -> bool:
    return r.get("failureReason") == 2


def _is_transient_error_row(r: Row) -> bool:
    return _is_error_row(r) and classify_error(_row_error(r)) == "transient"


def _is_pass(r: Row) -> bool:
    if r.get("failureReason") in (1, 2):
        return False
    grading = r.get("gradingResult") or {}
    return r.get("success") is True or grading.get("pass") is True


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _log(path: Path, line: str) -> None:
    try:
        with open(path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def _to_jsonl(rows: list[Row]) -> str:
    return "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)


def _read_jsonl(path: Path) -> list[Row]:
    out: list[Row] = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    value = json.loads(line)
                except ValueError:
                    continue  # a line cut off by a crash mid-write
                if isinstance(value, dict):
                    out.append(value)
    except FileNotFoundError:
        pass
    return out


def _read_checkpoint(path: Path, test_count: int) -> dict[int, Row]:
    """Rows from earlier attempts that already have a verdict (transient errors re-run)."""
    done: dict[int, Row] = {}
    for row in _read_jsonl(path):
        idx = row.get("testIdx")
        if isinstance(idx, int) and 0 <= idx < test_count and not _is_transient_error_row(row):
            done[idx] = row
    return done


@dataclass
class ShardOptions:
    run_id: str
    run_dir: Path
    shard_index: int
    range_start: int
    range_end: int
    output_path: Path
    log_path: Path
    concurrency: int
    timeout_ms: int


ProgressFn = Callable[[dict[str, int]], Awaitable[None]]
CancelledFn = Callable[[], Awaitable[bool]]


async def run_shard(
    cli: PromptfooCli,
    config: Config,
    opts: ShardOptions,
    *,
    on_progress: ProgressFn,
    is_cancelled: CancelledFn,
) -> dict[str, int]:
    suite = load_generated_suite(opts.run_dir)
    all_tests: list[dict] = suite["tests"][opts.range_start : opts.range_end]
    base = {k: v for k, v in suite.items() if k != "tests"}
    total = len(all_tests)
    checkpoint = checkpoint_path_for(opts.output_path)
    live_path = opts.run_dir / f"shard-{opts.shard_index}.live.jsonl"
    round_cfg = opts.run_dir / f"shard-{opts.shard_index}.eval.json"
    round_out = opts.run_dir / f"shard-{opts.shard_index}.eval-out.jsonl"
    hook_arg = cli.install_hook(opts.run_dir)

    rows = _read_checkpoint(checkpoint, total)
    reused = len(rows)
    checkpoint.write_text(_to_jsonl(list(rows.values())), encoding="utf-8")
    opts.output_path.write_text("", encoding="utf-8")
    _log(
        opts.log_path,
        f"[run started {_now()}] tests {opts.range_start}..{opts.range_end - 1} ({total})"
        + (f" -- {reused} already done in an earlier attempt, reused without calling the provider" if reused else ""),
    )

    async def report() -> None:
        done = list(rows.values())
        passed = sum(1 for r in done if _is_pass(r))
        await on_progress({"completed": len(done), "total": total, "pass": passed, "fail": len(done) - passed})

    def adopt(raw: Row, pending: list[int], round_no: int) -> int | None:
        """Re-keys a CLI row to this shard's index space and restores the original vars
        (promptfoo's sanitiser blanks base64-looking vars to "[REDACTED]")."""
        local_pos = raw.get("testIdx")
        if not isinstance(local_pos, int) or not 0 <= local_pos < len(pending):
            return None
        idx = pending[local_pos]
        row = dict(raw)
        row["testIdx"] = idx
        original = (all_tests[idx] or {}).get("vars")
        if isinstance(original, dict):
            row["vars"] = {**(row.get("vars") or {}), **original}
            if isinstance(row.get("testCase"), dict):
                row["testCase"] = {**row["testCase"], "vars": {**(row["testCase"].get("vars") or {}), **original}}
        if round_no > 0:
            row["metadata"] = {**(row.get("metadata") or {}), "retryRounds": round_no}
        return idx, row  # type: ignore[return-value]

    loop = asyncio.get_running_loop()
    deadline = loop.time() + opts.timeout_ms / 1000
    rounds = max(0, config.test_retry_rounds)
    stop = asyncio.Event()
    last_round_rate_limited = 0

    try:
        await report()
        for round_no in range(rounds + 1):
            pending = [i for i in range(total) if i not in rows]
            if not pending:
                break
            if await is_cancelled():
                raise ShardCancelled()
            if round_no > 0:
                wait = backoff_ms(round_no) / 1000
                _log(opts.log_path, f"[retry round {round_no}/{rounds} {_now()}] {len(pending)} test(s) in {wait:.1f}s")
                await asyncio.sleep(min(wait, max(0.0, deadline - loop.time())))
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise CliTimeout()

            # The round's config: the suite minus tests, plus only the tests still pending.
            round_suite = copy.copy(base)
            round_suite["tests"] = [all_tests[i] for i in pending]
            round_cfg.write_text(json.dumps(round_suite), encoding="utf-8")
            live_path.write_text("", encoding="utf-8")
            round_out.unlink(missing_ok=True)

            args = [
                "eval", "-c", round_cfg.name, "-o", round_out.name,
                "-j", str(max(1, min(opts.concurrency, len(pending)))),
                "--no-progress-bar", "--no-table", "--no-write", "--no-share",
                "-x", hook_arg,
            ]
            if not config.cache:
                args.append("--no-cache")
            rl = config.rate_limit
            env_extra = {
                "TR_LIVE_RESULTS": str(live_path),
                "TR_REDIS_URL": config.redis_url,
                "TR_RPM": str(rl.requests_per_minute),
                "TR_TPM": str(rl.tokens_per_minute),
                "TR_CALLS_PER_TEST": str(rl.calls_per_test),
            }

            # Tail the hook's live results while the CLI runs: progress + checkpoint.
            seen_live = 0

            async def absorb_live(final_round: bool) -> None:
                nonlocal seen_live
                live = _read_jsonl(live_path)
                fresh = live[seen_live:]
                seen_live = len(live)
                changed = False
                with open(checkpoint, "a", encoding="utf-8") as cp:
                    for raw in fresh:
                        adopted = adopt(raw, pending, round_no)
                        if not adopted:
                            continue
                        idx, row = adopted  # type: ignore[misc]
                        if _is_transient_error_row(row) and not final_round:
                            continue  # retried next round
                        rows[idx] = row
                        cp.write(json.dumps(row, ensure_ascii=False) + "\n")
                        changed = True
                if changed:
                    await report()

            async def watch() -> None:
                while not stop.is_set():
                    await asyncio.sleep(2)
                    await absorb_live(round_no == rounds)
                    if await is_cancelled():
                        stop.set()

            config_dir = cli.new_scratch_config_dir()
            watcher = asyncio.create_task(watch())
            try:
                res = await cli.run(
                    args,
                    env=cli.worker_env(config_dir, env_extra),
                    cwd=opts.run_dir,
                    log_path=opts.log_path,
                    timeout_s=remaining,
                    should_stop=stop,
                )
            except CliCancelled:
                raise ShardCancelled() from None
            finally:
                watcher.cancel()
                shutil.rmtree(config_dir, ignore_errors=True)

            final_round = round_no == rounds
            # The -o output is authoritative for this round; fall back to the live rows.
            out_rows = _read_jsonl(round_out)
            if not out_rows:
                await absorb_live(final_round)
                if res.exit_code not in (0, EXIT_TESTS_FAILED):
                    raise RuntimeError(f"promptfoo eval failed (exit {res.exit_code}): {_last_line(res.tail)}")
            round_rows: list[Row] = []
            for raw in out_rows:
                adopted = adopt(raw, pending, round_no)
                if not adopted:
                    continue
                idx, row = adopted  # type: ignore[misc]
                round_rows.append(row)
                if _is_transient_error_row(row) and not final_round:
                    rows.pop(idx, None)
                    continue
                rows[idx] = row
            checkpoint.write_text(_to_jsonl(list(rows.values())), encoding="utf-8")
            await report()

            # Systemic config/auth problem: stop once the first tests all hit one permanent error.
            done = list(rows.values()) + [r for r in round_rows if r.get("testIdx") not in rows]
            errors = [_row_error(r) for r in done if _is_error_row(r)]
            if (
                round_no == 0
                and len(done) >= min(3, total)
                and done
                and len(errors) == len(done)
                and classify_error(errors[0]) == "permanent"
                and all(e == errors[0] for e in errors)
            ):
                raise PermanentShardError(f"every test failed with a non-retryable error: {errors[0].splitlines()[0][:300]}")

            last_round_rate_limited = sum(1 for r in round_rows if _is_error_row(r) and is_rate_limit(_row_error(r)))

        ordered = sorted(rows.values(), key=lambda r: r["testIdx"])
        opts.output_path.write_text(_to_jsonl(ordered), encoding="utf-8")
        still = sum(1 for r in ordered if _is_transient_error_row(r))
        _log(
            opts.log_path,
            f"[run finished {_now()}] {len(ordered)} result(s)"
            + (f", {reused} reused from checkpoint" if reused else "")
            + (f", {still} still erroring after {rounds} retry round(s)" if still else ""),
        )
        if last_round_rate_limited:
            # Drop the rate-limited verdicts from the checkpoint so the requeued job re-runs them.
            keep = [r for r in ordered if not (_is_error_row(r) and is_rate_limit(_row_error(r)))]
            checkpoint.write_text(_to_jsonl(keep), encoding="utf-8")
            raise RateLimitedShard(f"{last_round_rate_limited} test(s) still rate-limited after {rounds} retry round(s)")
        passed = sum(1 for r in ordered if _is_pass(r))
        return {"pass": passed, "fail": len(ordered) - passed, "error": 0, "total": len(ordered)}
    except BaseException as err:
        # Keep what finished visible even though the shard failed; the checkpoint stays, so the
        # next attempt only runs what's missing.
        opts.output_path.write_text(_to_jsonl(sorted(rows.values(), key=lambda r: r["testIdx"])), encoding="utf-8")
        if isinstance(err, CliTimeout):
            msg = f"shard timed out after {opts.timeout_ms}ms"
            _log(opts.log_path, f"[run error {_now()}] {msg}")
            raise RuntimeError(msg) from None
        if isinstance(err, (PermanentShardError, RateLimitedShard, RuntimeError)):
            _log(opts.log_path, f"[run error {_now()}] {err}")
        raise
    finally:
        stop.set()
        for p in (round_cfg, round_out, live_path):
            p.unlink(missing_ok=True)


def _last_line(tail: str) -> str:
    lines = [l for l in tail.splitlines() if l.strip()]
    for line in reversed(lines):
        if "error" in line.lower():
            return line.strip()[:500]
    return (lines[-1].strip() if lines else "no output")[:500]
