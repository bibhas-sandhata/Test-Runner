"""Idempotency for every mutating request carrying an `Idempotency-Key` header (the frontend sends
one on every mutation and reuses it when it retries):

- the key is claimed atomically (INSERT ... ON CONFLICT DO NOTHING) before the handler runs;
- completed 2xx/4xx JSON responses are stored and replayed verbatim for the same key;
- same key + different method/path/body -> 422; same key still running -> 409 + Retry-After;
- 5xx responses are not stored: the claim is released so a retry can run the work again;
- keys expire after KEY_TTL_HOURS.
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

import asyncpg
from starlette.types import ASGIApp, Message, Receive, Scope, Send

log = logging.getLogger(__name__)
KEY_TTL_HOURS = 24
MAX_KEY_LENGTH = 200
IN_PROGRESS = 0


def _stable(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


async def _send_json(send: Send, status: int, body: Any, headers: list[tuple[bytes, bytes]] | None = None) -> None:
    payload = json.dumps(body).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(payload)).encode()), *(headers or [])],
        }
    )
    await send({"type": "http.response.body", "body": payload})


class IdempotencyMiddleware:
    """Pure ASGI middleware (buffers the request body and the JSON response)."""

    def __init__(self, app: ASGIApp, pool_getter):
        self.app = app
        self.pool_getter = pool_getter

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            return await self.app(scope, receive, send)
        headers = {k.decode().lower(): v.decode() for k, v in scope["headers"]}
        key = headers.get("idempotency-key")
        if not key:
            return await self.app(scope, receive, send)
        if len(key) > MAX_KEY_LENGTH:
            return await _send_json(send, 400, {"error": f"Idempotency-Key must be at most {MAX_KEY_LENGTH} characters"})

        # Buffer the body so it can be fingerprinted and replayed to the app.
        chunks = []
        more = True
        while more:
            msg = await receive()
            chunks.append(msg.get("body", b""))
            more = msg.get("more_body", False)
        raw = b"".join(chunks)
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw.decode(errors="replace")
        fingerprint = hashlib.sha256(f"{scope['method']} {scope['path']}\n{_stable(parsed)}".encode()).hexdigest()

        pool: asyncpg.Pool = self.pool_getter()
        claimed = await pool.execute(
            """INSERT INTO idempotency_keys (key, request_hash, response_status, response_body)
               VALUES ($1, $2, $3, 'null'::jsonb) ON CONFLICT (key) DO NOTHING""",
            key, fingerprint, IN_PROGRESS,
        )
        if claimed.endswith(" 0"):
            existing = await pool.fetchrow("SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key=$1", key)
            if existing is not None:
                if existing["request_hash"] != fingerprint:
                    return await _send_json(send, 422, {"error": "Idempotency-Key was already used for a different request"})
                if existing["response_status"] == IN_PROGRESS:
                    return await _send_json(
                        send, 409, {"error": "A request with this Idempotency-Key is still being processed"}, [(b"retry-after", b"1")]
                    )
                return await _send_json(send, existing["response_status"], existing["response_body"], [(b"idempotent-replayed", b"true")])

        sent_body = False

        async def replay_receive() -> Message:
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": raw, "more_body": False}
            return await receive()

        status = 500
        body_parts: list[bytes] = []
        is_json = False

        async def capture_send(message: Message) -> None:
            nonlocal status, is_json
            if message["type"] == "http.response.start":
                status = message["status"]
                ctype = dict((k.decode().lower(), v.decode()) for k, v in message.get("headers", [])).get("content-type", "")
                is_json = ctype.startswith("application/json")
            elif message["type"] == "http.response.body":
                body_parts.append(message.get("body", b""))
            await send(message)

        try:
            await self.app(scope, replay_receive, capture_send)
        except BaseException:
            await pool.execute("DELETE FROM idempotency_keys WHERE key=$1 AND response_status=$2", key, IN_PROGRESS)
            raise
        try:
            if status >= 500 or not is_json:
                await pool.execute("DELETE FROM idempotency_keys WHERE key=$1 AND response_status=$2", key, IN_PROGRESS)
            else:
                body = json.loads(b"".join(body_parts) or b"null")
                await pool.execute(
                    "UPDATE idempotency_keys SET response_status=$2, response_body=$3 WHERE key=$1", key, status, body
                )
        except Exception:  # noqa: BLE001
            log.exception("failed to record idempotency key")


async def prune_idempotency_keys(pool: asyncpg.Pool) -> None:
    await pool.execute(f"DELETE FROM idempotency_keys WHERE created_at < now() - interval '{KEY_TTL_HOURS} hours'")
