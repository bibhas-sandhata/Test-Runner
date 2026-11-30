"""Runs the promptfoo CLI as a subprocess, with per-worker isolated state.

Isolation (one worker *process* = one state root under WORKER_STATE_DIR):

    <state>/cache/        promptfoo disk cache, shared by this process's CLI runs
    <state>/enterprise/   PROMPTFOO_CONFIG_DIR logged in to on-prem Enterprise (push only)
    <state>/runs/<uuid>/  a throwaway PROMPTFOO_CONFIG_DIR per CLI invocation, so no two
                          promptfoo processes ever share a SQLite database (no lock contention)

The Enterprise API key is passed ONLY to the login/import/share commands. promptfoo turns on
"cloud mode" whenever PROMPTFOO_API_KEY is set, and eval/generate must not talk to the
Enterprise server -- evals run here, and only the merged run is pushed at the end.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import signal
import socket
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

from ..config import Config

HOOK_SOURCE = Path(__file__).with_name("hooks") / "eval_hook.cjs"
HOOK_FILE_NAME = ".tr-eval-hook.cjs"
NODE_MODULES = Path(__file__).resolve().parents[2] / "node_modules"

# Exit code promptfoo eval uses when the run worked but some tests failed.
EXIT_TESTS_FAILED = 100

# Never forwarded to eval/generate subprocesses (see module docstring).
_ENTERPRISE_ONLY_VARS = ("PROMPTFOO_API_KEY", "PROMPTFOO_CLOUD_API_URL", "PROMPTFOO_REMOTE_APP_BASE_URL", "PROMPTFOO_TEAM")


class CliTimeout(Exception):
    pass


class CliCancelled(Exception):
    pass


@dataclass
class CliResult:
    exit_code: int
    tail: str  # last lines of combined stdout/stderr, for error messages


class PromptfooCli:
    def __init__(self, config: Config):
        self.config = config
        self.state_root = Path(config.worker_state_dir) / f"{socket.gethostname()}-{os.getpid()}"
        self.cache_dir = self.state_root / "cache"
        self.enterprise_dir = self.state_root / "enterprise"
        self.scratch_dir = self.state_root / "runs"
        self._enterprise_lock = asyncio.Lock()
        self._logged_in = False

    # -- lifecycle -----------------------------------------------------------------------
    def prepare(self) -> None:
        shutil.rmtree(self.state_root, ignore_errors=True)
        for d in (self.cache_dir, self.enterprise_dir, self.scratch_dir):
            d.mkdir(parents=True, exist_ok=True)

    def cleanup(self) -> None:
        shutil.rmtree(self.state_root, ignore_errors=True)

    # -- environment ---------------------------------------------------------------------
    def _base_env(self) -> dict[str, str]:
        env = dict(os.environ)
        env.update(
            {
                # Headless: promptfoo must never prompt on a TTY (e.g. the "work email" prompt).
                "CI": "true",
                "PROMPTFOO_DISABLE_TELEMETRY": "1",
                "PROMPTFOO_DISABLE_UPDATE": "1",
                "PROMPTFOO_CACHE_PATH": str(self.cache_dir),
                "NODE_PATH": str(NODE_MODULES),
                "FORCE_COLOR": "0",
                "NO_COLOR": "1",
            }
        )
        if self.config.disable_remote_generation:
            env["PROMPTFOO_DISABLE_REMOTE_GENERATION"] = "true"
            env["PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION"] = "true"
        return env

    def worker_env(self, config_dir: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
        """Environment for eval/generate: isolated config dir, no Enterprise credentials."""
        env = self._base_env()
        for name in _ENTERPRISE_ONLY_VARS:
            env.pop(name, None)
        env["PROMPTFOO_CONFIG_DIR"] = str(config_dir)
        env["PROMPTFOO_DISABLE_SHARING"] = "1"
        if extra:
            env.update(extra)
        return env

    def enterprise_env(self) -> dict[str, str]:
        ent = self.config.enterprise
        env = self._base_env()
        env["PROMPTFOO_CONFIG_DIR"] = str(self.enterprise_dir)
        env["PROMPTFOO_API_KEY"] = ent.api_key
        env["PROMPTFOO_CLOUD_API_URL"] = ent.api_url
        if ent.app_url:
            env["PROMPTFOO_REMOTE_APP_BASE_URL"] = ent.app_url
            env["PROMPTFOO_SHARING_APP_BASE_URL"] = ent.app_url
        env.pop("PROMPTFOO_DISABLE_SHARING", None)
        return env

    def new_scratch_config_dir(self) -> Path:
        d = self.scratch_dir / uuid.uuid4().hex
        d.mkdir(parents=True, exist_ok=True)
        return d

    @staticmethod
    def install_hook(run_dir: Path) -> str:
        """Copies the eval hook next to the run's configs; returns the -x argument.
        (Relative to the config file, so Windows drive letters never confuse the parser.)"""
        target = run_dir / HOOK_FILE_NAME
        if not target.exists() or target.stat().st_mtime < HOOK_SOURCE.stat().st_mtime:
            shutil.copyfile(HOOK_SOURCE, target)
        return f"file://{HOOK_FILE_NAME}:extensionHook"

    # -- running ---------------------------------------------------------------------------
    async def run(
        self,
        args: list[str],
        *,
        env: dict[str, str],
        cwd: Path,
        log_path: Path | None,
        timeout_s: float | None = None,
        should_stop: "asyncio.Event | None" = None,
    ) -> CliResult:
        """Runs `promptfoo <args>`; output is appended to log_path. Kills the whole process
        tree on timeout or when `should_stop` is set."""
        cmd = [*self.config.promptfoo_cmd, *args]
        kwargs: dict = {}
        if sys.platform != "win32":
            kwargs["start_new_session"] = True  # own process group, so kill() takes children too
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(cwd),
            env=env,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **kwargs,
        )
        tail: list[str] = []
        log = open(log_path, "a", encoding="utf-8") if log_path else None

        async def pump() -> None:
            assert proc.stdout is not None
            async for raw in proc.stdout:
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if log:
                    log.write(line + "\n")
                    log.flush()
                tail.append(line)
                if len(tail) > 40:
                    del tail[0]

        pump_task = asyncio.create_task(pump())
        wait_task = asyncio.create_task(proc.wait())
        stop_task = asyncio.create_task(should_stop.wait()) if should_stop else None
        try:
            pending = {wait_task} | ({stop_task} if stop_task else set())
            done, _ = await asyncio.wait(pending, timeout=timeout_s, return_when=asyncio.FIRST_COMPLETED)
            if wait_task not in done:
                self._kill(proc)
                await proc.wait()
                await pump_task
                if stop_task and stop_task in done:
                    raise CliCancelled()
                raise CliTimeout()
            await pump_task
            return CliResult(exit_code=proc.returncode or 0, tail="\n".join(tail))
        except asyncio.CancelledError:
            self._kill(proc)
            raise
        finally:
            if stop_task:
                stop_task.cancel()
            if log:
                log.close()

    @staticmethod
    def _kill(proc: asyncio.subprocess.Process) -> None:
        if proc.returncode is not None:
            return
        try:
            if sys.platform != "win32":
                os.killpg(proc.pid, signal.SIGKILL)
            else:
                proc.kill()
        except ProcessLookupError:
            pass

    # -- Enterprise ------------------------------------------------------------------------
    async def ensure_enterprise_login(self) -> None:
        """Non-interactive `promptfoo auth login` into this process's enterprise config dir."""
        ent = self.config.enterprise
        if not ent.enabled or self._logged_in:
            return
        async with self._enterprise_lock:
            if self._logged_in:
                return
            args = ["auth", "login", "--host", ent.api_url, "--api-key", ent.api_key]
            if ent.team:
                args += ["--team", ent.team]
            res = await self.run(args, env=self.enterprise_env(), cwd=self.enterprise_dir, log_path=None, timeout_s=120)
            if res.exit_code != 0:
                raise RuntimeError(f"promptfoo auth login failed (exit {res.exit_code}): {_redact(res.tail, ent.api_key)}")
            self._logged_in = True

    @property
    def enterprise_lock(self) -> asyncio.Lock:
        return self._enterprise_lock


def _redact(text: str, secret: str) -> str:
    return text.replace(secret, "[redacted]") if secret else text


def redact(text: str, secret: str) -> str:
    return _redact(text, secret)
