"""Plugin and strategy catalogs, read from the installed promptfoo package."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from pathlib import Path

from ..config import Config
from ..promptfoo.cli import NODE_MODULES

log = logging.getLogger(__name__)

_DESCRIPTIONS: dict[str, str] = json.loads(Path(__file__).with_name("strategyDescriptions.json").read_text(encoding="utf-8"))
_CATALOG_SCRIPT = Path(__file__).resolve().parents[1] / "promptfoo" / "hooks" / "catalog.cjs"
_PLUGIN_LINE = re.compile(r"^([\w:.-]+):\s*(.+)$")
# Strategies promptfoo still registers but no longer runs (skipped with a warning).
_DEPRECATED_STRATEGIES = {"simba"}

_ids: dict | None = None
_plugins: list[dict] | None = None
_lock = asyncio.Lock()


def _env() -> dict[str, str]:
    env = dict(os.environ)
    env.update({"CI": "true", "PROMPTFOO_DISABLE_TELEMETRY": "1", "PROMPTFOO_DISABLE_UPDATE": "1", "NODE_PATH": str(NODE_MODULES)})
    for name in ("PROMPTFOO_API_KEY", "PROMPTFOO_CLOUD_API_URL"):
        env.pop(name, None)
    return env


async def _exec(*cmd: str) -> str:
    proc = await asyncio.create_subprocess_exec(
        *cmd, env=_env(), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.DEVNULL
    )
    out, err = await asyncio.wait_for(proc.communicate(), timeout=120)
    if proc.returncode != 0:
        raise RuntimeError(f"{cmd[:2]} exited {proc.returncode}: {err.decode(errors='replace')[-500:]}")
    return out.decode("utf-8", errors="replace")


async def _catalog_ids() -> dict:
    global _ids
    if _ids is None:
        node = os.environ.get("NODE_BIN", "node")
        _ids = json.loads(await _exec(node, str(_CATALOG_SCRIPT)))
    return _ids


async def list_plugins(config: Config) -> list[dict]:
    """Plugin ids from promptfoo's API, descriptions from `promptfoo redteam plugins`."""
    global _plugins
    async with _lock:
        if _plugins is not None:
            return _plugins
        ids = set((await _catalog_ids())["plugins"])
        descriptions: dict[str, str] = {}
        try:
            out = await _exec(*config.promptfoo_cmd, "redteam", "plugins")
            for line in out.splitlines():
                m = _PLUGIN_LINE.match(line.strip())
                if m:
                    descriptions[m.group(1)] = m.group(2)
        except Exception as err:  # noqa: BLE001
            log.error("failed to list promptfoo redteam plugins via CLI, falling back to ids only: %s", err)
        _plugins = [{"id": i, "description": descriptions.get(i)} for i in sorted(ids)]
        return _plugins


async def list_strategies() -> list[dict]:
    ids = (await _catalog_ids())["strategies"]
    return sorted(
        ({"id": s, "description": _DESCRIPTIONS.get(s)} for s in ids if s not in _DEPRECATED_STRATEGIES),
        key=lambda e: e["id"],
    )
