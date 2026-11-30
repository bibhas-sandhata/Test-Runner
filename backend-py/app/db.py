"""Postgres pool (asyncpg) and the idempotent schema migration."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

import asyncpg

SCHEMA = Path(__file__).with_name("schema.sql")


async def _init_connection(conn: asyncpg.Connection) -> None:
    for typ in ("json", "jsonb"):
        await conn.set_type_codec(typ, encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def create_pool(database_url: str) -> asyncpg.Pool:
    return await asyncpg.create_pool(database_url, min_size=1, max_size=20, init=_init_connection)


async def migrate(pool: asyncpg.Pool) -> None:
    async with pool.acquire() as conn:
        # Several processes may start at once; serialise the DDL.
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(724113)")
            await conn.execute(SCHEMA.read_text(encoding="utf-8"))


def jsonable(value: Any) -> Any:
    """Postgres values -> JSON-friendly values (same shapes node-postgres produced)."""
    if isinstance(value, asyncpg.Record):
        return {k: jsonable(v) for k, v in value.items()}
    if isinstance(value, dict):
        return {k: jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    if isinstance(value, dt.datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=dt.timezone.utc)
        return value.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    return value


def row(record: asyncpg.Record | None) -> dict[str, Any] | None:
    return None if record is None else jsonable(record)


def rows(records: list[asyncpg.Record]) -> list[dict[str, Any]]:
    return [jsonable(r) for r in records]
