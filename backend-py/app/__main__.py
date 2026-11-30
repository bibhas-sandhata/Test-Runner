"""Entry point: `python -m app`. ROLE=all runs the API and workers in one process; ROLE=api /
ROLE=worker split them so worker pods scale independently of the API."""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import sys
from pathlib import Path


def _load_env_file() -> None:
    """Loads ENV_FILE (default: ../.env, then ./.env) without overriding real env vars. Local dev
    only -- deployed environments inject config and secrets from Secrets Manager / k8s secrets."""
    here = Path(__file__).resolve().parents[1]
    candidates = [Path(os.environ["ENV_FILE"])] if os.environ.get("ENV_FILE") else [here.parent / ".env", here / ".env"]
    for path in candidates:
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key, value = key.strip(), value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
        return


async def main() -> None:
    _load_env_file()
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    log = logging.getLogger("app")

    import redis.asyncio as aioredis
    import uvicorn

    from .cache import Cache
    from .config import load_config
    from .db import create_pool, migrate
    from .http.app import create_app
    from .http.idempotency import prune_idempotency_keys
    from .queues import create_queues
    from .services.runs import Deps
    from .workers.main import Workers

    config = load_config()
    Path(config.runs_base_dir).mkdir(parents=True, exist_ok=True)
    pool = await create_pool(config.database_url)
    await migrate(pool)
    queues = create_queues(config.redis_url)
    redis_client = aioredis.from_url(config.redis_url, decode_responses=True)
    deps = Deps(pool=pool, queues=queues, config=config, cache=Cache(redis_client))

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, RuntimeError):  # Windows
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))

    tasks: list[asyncio.Task] = []
    server = None
    workers = None

    if config.role in ("all", "api"):
        async def prune_loop() -> None:
            while True:
                try:
                    await prune_idempotency_keys(pool)
                except Exception:  # noqa: BLE001
                    log.exception("idempotency key prune failed")
                await asyncio.sleep(3600)

        tasks.append(asyncio.create_task(prune_loop()))
        server = uvicorn.Server(uvicorn.Config(create_app(deps), host="0.0.0.0", port=config.port, log_level="info", proxy_headers=True))
        server.install_signal_handlers = lambda: None  # we handle signals ourselves
        tasks.append(asyncio.create_task(server.serve()))
        log.info("API listening on :%s (auth: %s)", config.port, config.auth.mode)

    if config.role in ("all", "worker"):
        workers = Workers(deps)
        workers.start()
        log.info(
            "workers %s started on queues %s (single x%s, iterative x%s, multi-turn x%s, generate x%s; promptfoo: %s; enterprise push: %s)",
            workers.worker_id,
            ",".join(config.worker_queues),
            config.shard_worker_concurrency,
            config.iterative_worker_concurrency,
            config.multi_turn_worker_concurrency,
            config.generate_worker_concurrency,
            " ".join(config.promptfoo_cmd),
            "on" if workers.push_enabled else "off",
        )

    await stop.wait()
    log.info("shutting down")
    if server:
        server.should_exit = True
    if workers:
        await workers.close()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await queues.close()
    await redis_client.aclose()
    await pool.close()


if __name__ == "__main__":
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    asyncio.run(main())
