"""Red team test generation via `promptfoo redteam generate` (subprocess)."""

from __future__ import annotations

import datetime as dt
import json
import shutil
from pathlib import Path
from typing import Any

import yaml

from ..promptfoo.cli import CliTimeout, PromptfooCli

try:  # libyaml is much faster on large suites
    _Loader = yaml.CSafeLoader
except AttributeError:  # pragma: no cover
    _Loader = yaml.SafeLoader


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _log(path: Path, line: str) -> None:
    try:
        with open(path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def _last_error_line(tail: str) -> str:
    lines = [l for l in tail.splitlines() if l.strip()]
    for line in reversed(lines):
        if "error" in line.lower():
            return line.strip()
    return lines[-1].strip() if lines else "no output"


async def generate_test_suite(
    cli: PromptfooCli,
    *,
    run_dir: Path,
    source_config: str,
    log_path: Path,
    timeout_ms: int,
    max_concurrency: int,
    cache: bool,
) -> dict[str, Any]:
    """Runs generation with `max_concurrency` parallel LLM calls and returns the generated
    config (prompts, targets, defaultTest, redteam, tests). Also saved as generated.json."""
    out_yaml = run_dir / "generated.yaml"
    out_yaml.unlink(missing_ok=True)
    args = [
        "redteam", "generate",
        "-c", source_config,
        "-o", out_yaml.name,
        "-j", str(max_concurrency),
        "--force",
        "--no-progress-bar",
    ]
    if not cache:
        args.append("--no-cache")

    _log(log_path, f"[generate started {_now()}] maxConcurrency={max_concurrency}")
    config_dir = cli.new_scratch_config_dir()
    try:
        res = await cli.run(args, env=cli.worker_env(config_dir), cwd=run_dir, log_path=log_path, timeout_s=timeout_ms / 1000)
    except CliTimeout:
        msg = f"generation timed out after {timeout_ms}ms"
        _log(log_path, f"[generate error {_now()}] {msg}")
        raise RuntimeError(msg) from None
    finally:
        shutil.rmtree(config_dir, ignore_errors=True)

    if res.exit_code != 0 or not out_yaml.exists():
        msg = f"promptfoo redteam generate failed (exit {res.exit_code}): {_last_error_line(res.tail)}"
        _log(log_path, f"[generate error {_now()}] {msg}")
        raise RuntimeError(msg)

    with open(out_yaml, encoding="utf-8") as f:
        generated = yaml.load(f, Loader=_Loader) or {}
    tests = generated.get("tests") if isinstance(generated, dict) else None
    if not isinstance(tests, list) or not tests:
        msg = "generation produced zero test cases -- check the plugin/strategy selection"
        _log(log_path, f"[generate error {_now()}] {msg}")
        raise RuntimeError(msg)

    (run_dir / "generated.json").write_text(json.dumps(generated), encoding="utf-8")
    _log(log_path, f"[generate finished {_now()}] {len(tests)} test case(s)")
    return generated
