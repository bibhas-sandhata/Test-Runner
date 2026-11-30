"""Redis-backed response cache shared by every API process.

Only for data that is immutable or slow-changing (catalogs, translations, generated test
cases, results of finished runs). Any Redis failure degrades to "no cache"."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Awaitable, Callable, TypeVar

import redis.asyncio as aioredis

PREFIX = "tr:cache:"
T = TypeVar("T")


class TTL:
    catalog = 24 * 60 * 60
    translation = 30 * 24 * 60 * 60
    test_cases = 10 * 60
    finished_results = 10 * 60


def cache_key(*parts: Any) -> str:
    raw = json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:40]


class Cache:
    def __init__(self, client: aioredis.Redis):
        self.redis = client

    async def get_or_set(self, key: str, ttl: int, compute: Callable[[], Awaitable[T]]) -> tuple[T, bool]:
        k = PREFIX + key
        try:
            cached = await self.redis.get(k)
            if cached is not None:
                return json.loads(cached), True
        except Exception:
            pass
        value = await compute()
        try:
            await self.redis.set(k, json.dumps(value, default=str), ex=ttl)
        except Exception:
            pass
        return value, False

    async def get_many(self, keys: list[str]) -> list[str | None]:
        if not keys:
            return []
        try:
            return await self.redis.mget([PREFIX + k for k in keys])
        except Exception:
            return [None] * len(keys)

    async def set_many(self, entries: list[tuple[str, str]], ttl: int) -> None:
        if not entries:
            return
        try:
            pipe = self.redis.pipeline()
            for k, v in entries:
                pipe.set(PREFIX + k, v, ex=ttl)
            await pipe.execute()
        except Exception:
            pass
