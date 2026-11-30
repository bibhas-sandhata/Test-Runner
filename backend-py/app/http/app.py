"""FastAPI application. The API only validates, records and enqueues -- it never runs an eval."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from ..services.runs import Deps, HttpError
from ..services.translate import translate_texts
from .auth import Authenticator
from .idempotency import IdempotencyMiddleware
from .routes_admin_queue import create_admin_queue_router
from .routes_runs import create_runs_router
from .validation import Query, TranslateBody, validate

log = logging.getLogger(__name__)


def create_app(deps: Deps) -> FastAPI:
    app = FastAPI(title="promptfoo orchestrator", docs_url="/docs", redoc_url=None)
    authenticator = Authenticator(deps.config.auth)

    @app.exception_handler(HttpError)
    async def http_error(_: Request, err: HttpError):
        return JSONResponse({"error": err.message}, status_code=err.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, err: RequestValidationError):
        return JSONResponse({"error": f"Invalid request -- {err.errors()}"}, status_code=400)

    @app.exception_handler(Exception)
    async def unhandled(_: Request, err: Exception):
        log.exception("unhandled error")
        return JSONResponse({"error": str(err) or "internal error"}, status_code=500)

    # Order: CORS (outermost) -> auth -> idempotency -> routes. Auth runs before the
    # idempotency claim so unauthenticated requests never touch the key table.
    app.add_middleware(IdempotencyMiddleware, pool_getter=lambda: deps.pool)

    @app.middleware("http")
    async def auth(request: Request, call_next):
        try:
            if deps.config.auth.mode == "oidc":
                user = await asyncio.to_thread(authenticator.authenticate, request)
            else:
                user = authenticator.authenticate(request)
        except HttpError as err:
            return JSONResponse({"error": err.message}, status_code=err.status, headers={"WWW-Authenticate": "Bearer"})
        request.state.user = user
        return await call_next(request)

    if deps.config.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=deps.config.cors_origins,
            allow_methods=["*"],
            allow_headers=["*"],
            allow_credentials=True,
            expose_headers=["Content-Disposition", "X-Cache", "Retry-After"],
        )

    @app.get("/healthz")
    async def healthz():
        try:
            await deps.pool.fetchval("SELECT 1")
            return {"ok": True}
        except Exception as err:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": str(err)}, status_code=503)

    @app.get("/me")
    async def me(request: Request):
        return {"user": getattr(request.state, "user", None), "authMode": deps.config.auth.mode}

    @app.post("/translate")
    async def translate(request: Request):
        Query(request.query_params).done()
        raw = await request.body()
        body: Any = json.loads(raw) if raw else None
        b = validate(TranslateBody, body)
        try:
            return {"translations": await translate_texts(deps.cache, b.texts)}
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise HttpError(502, str(err)) from None

    app.include_router(create_runs_router(deps))
    app.include_router(create_admin_queue_router(deps.queues))
    return app
