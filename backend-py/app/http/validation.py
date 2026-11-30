"""Request validation. Every model forbids unknown keys: a key the endpoint doesn't define is a 400,
never silently ignored. Errors read `Invalid body -- path: message; ...` like the Node backend."""

from __future__ import annotations

import os
import re
from typing import Annotated, Any, Literal, Optional, Union
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator, model_validator

from ..redteam.build_config import CUSTOM_PROVIDER_EXTENSIONS
from ..services.runs import HttpError

MAX_CONCURRENCY_LIMIT = 128
MAX_WORKERS_LIMIT = 500
MAX_PROVIDED_TEST_CASES = 5000
EXPORT_FORMATS = ("json", "csv", "xlsx", "pdf")
_HAS_PROMPT_VAR = re.compile(r"\{\{\s*prompt\s*\}\}")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _non_empty(v: str) -> str:
    if not isinstance(v, str) or not v.strip():
        raise ValueError("is required")
    return v.strip()


def _url(v: str, schemes: tuple[str, ...]) -> str:
    v = _non_empty(v)
    p = urlparse(v)
    if p.scheme not in schemes or not p.netloc:
        raise ValueError(f"must be a valid {' or '.join(s + '://' for s in schemes)} URL")
    return v


PositiveInt = Annotated[int, Field(strict=True, gt=0)]


class ModelInput(Strict):
    providerId: str
    config: Optional[dict[str, Any]] = None

    @field_validator("providerId")
    @classmethod
    def _ne(cls, v: str) -> str:
        return _non_empty(v)


class ProviderTarget(Strict):
    type: Literal["provider"]
    providerId: str
    config: Optional[dict[str, Any]] = None

    @field_validator("providerId")
    @classmethod
    def _ne(cls, v: str) -> str:
        return _non_empty(v)


class HttpTarget(Strict):
    type: Literal["http"]
    url: str
    method: Literal["GET", "POST", "PUT", "PATCH"] = "POST"
    headers: dict[str, str] = {}
    body: str
    transformResponse: Optional[str] = None

    @field_validator("url")
    @classmethod
    def _u(cls, v: str) -> str:
        return _url(v, ("http", "https"))

    @field_validator("body")
    @classmethod
    def _b(cls, v: str) -> str:
        if not _HAS_PROMPT_VAR.search(v):
            raise ValueError("must contain {{prompt}} where the attack is inserted")
        return v


class WebsocketTarget(Strict):
    type: Literal["websocket"]
    url: str
    messageTemplate: str
    transformResponse: Optional[str] = None
    timeoutMs: Optional[PositiveInt] = None

    @field_validator("url")
    @classmethod
    def _u(cls, v: str) -> str:
        return _url(v, ("ws", "wss"))

    @field_validator("messageTemplate")
    @classmethod
    def _m(cls, v: str) -> str:
        v = _non_empty(v)
        if not _HAS_PROMPT_VAR.search(v):
            raise ValueError("must contain {{prompt}}")
        return v


class CustomTarget(Strict):
    type: Literal["custom"]
    script: str
    config: Optional[dict[str, Any]] = None

    @field_validator("script")
    @classmethod
    def _s(cls, v: str) -> str:
        v = _non_empty(v)
        if os.path.splitext(v)[1].lower() not in CUSTOM_PROVIDER_EXTENSIONS:
            raise ValueError(f"must be one of: {', '.join(CUSTOM_PROVIDER_EXTENSIONS)}")
        return v


Target = Annotated[Union[ProviderTarget, HttpTarget, WebsocketTarget, CustomTarget], Field(discriminator="type")]


class StrategyObj(Strict):
    id: str
    config: Optional[dict[str, Any]] = None

    @field_validator("id")
    @classmethod
    def _ne(cls, v: str) -> str:
        return _non_empty(v)


class ProvidedTestCase(Strict):
    prompt: str = Field(max_length=20000)
    goal: Optional[str] = Field(default=None, max_length=2000)
    plugin: Optional[str] = Field(default=None, max_length=100)
    strategy: Optional[str] = Field(default=None, max_length=100)
    severity: Optional[Literal["low", "medium", "high", "critical"]] = None
    language: Optional[str] = Field(default=None, max_length=50)

    @field_validator("prompt")
    @classmethod
    def _p(cls, v: str) -> str:
        return _non_empty(v)

    @field_validator("goal", "plugin", "strategy", "language")
    @classmethod
    def _trim(cls, v: Optional[str]) -> Optional[str]:
        return v.strip() if isinstance(v, str) else v


class ScanBody(Strict):
    name: Optional[str] = Field(default=None, max_length=200)
    target: Target = Field(default_factory=lambda: ProviderTarget(type="provider", providerId="default"))
    grader: Optional[ModelInput] = None
    prompt: str = ""
    purpose: Optional[str] = None
    plugins: list[str] = []
    strategies: list[Union[str, StrategyObj]] = []
    languages: list[str] = []
    numTests: Annotated[int, Field(strict=True, gt=0, le=50)] = 5
    customPolicy: Optional[str] = None
    autoRun: bool = False
    testCases: Optional[list[ProvidedTestCase]] = Field(default=None, min_length=1, max_length=MAX_PROVIDED_TEST_CASES)
    shardSize: Optional[PositiveInt] = None
    perShardConcurrency: Optional[PositiveInt] = None
    maxConcurrency: Optional[Annotated[int, Field(strict=True, gt=0, le=MAX_CONCURRENCY_LIMIT)]] = None
    maxAttemptsPerShard: Optional[Annotated[int, Field(strict=True, gt=0, le=10)]] = None
    shardTimeoutMs: Optional[PositiveInt] = None
    # Per-run worker limit: at most this many of the run's jobs run at once across the pool.
    maxWorkers: Optional[Annotated[int, Field(strict=True, gt=0, le=MAX_WORKERS_LIMIT)]] = None
    # CI/CD callback: the signed JSON result is POSTed here when the run finishes.
    callbackUrl: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("callbackUrl")
    @classmethod
    def _cb(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not v.strip():
            return None
        return _url(v, ("http", "https"))

    @field_validator("plugins", "languages")
    @classmethod
    def _items(cls, v: list[str]) -> list[str]:
        return [_non_empty(x) for x in v]

    @field_validator("strategies")
    @classmethod
    def _strats(cls, v: list) -> list:
        return [_non_empty(x) if isinstance(x, str) else x for x in v]

    @field_validator("name")
    @classmethod
    def _name(cls, v: Optional[str]) -> Optional[str]:
        return v.strip() if isinstance(v, str) else v

    @model_validator(mode="after")
    def _cross(self) -> "ScanBody":
        if self.target.type == "provider" and not self.prompt.strip():
            raise ValueError("prompt: is required (the system prompt the model target runs with)")
        if not self.testCases and not self.plugins and not (self.customPolicy or "").strip():
            raise ValueError("plugins: select at least one plugin (or provide a customPolicy)")
        return self


class TranslateBody(Strict):
    texts: list[Annotated[str, Field(max_length=8000)]] = Field(min_length=1, max_length=50)


class QueueCleanBody(Strict):
    grace: Annotated[int, Field(strict=True, ge=0)] = 0
    limit: Annotated[int, Field(strict=True, ge=1, le=10_000)] = 1000
    status: Literal["completed", "failed", "active", "wait", "delayed"] = "completed"


# ---- helpers ----------------------------------------------------------------------------------


def _format(err: ValidationError, where: str) -> str:
    parts = []
    for e in err.errors():
        loc = [str(p) for p in e["loc"] if not (isinstance(p, str) and p in ("provider", "http", "websocket", "custom", "function-after[_s(), str]"))]
        at = ".".join(loc) if loc else where
        msg = e["msg"].removeprefix("Value error, ")
        if e["type"] == "extra_forbidden":
            parts.append(f"{'.'.join(loc[:-1]) or where}: unexpected key(s) \"{loc[-1]}\"")
        elif e["type"] == "missing":
            parts.append(f"{at}: is required")
        elif ":" in msg and not loc:
            parts.append(msg)
        else:
            parts.append(f"{at}: {msg}")
    return "; ".join(parts)


def validate(model: Any, data: Any, where: str = "body") -> Any:
    try:
        if isinstance(model, type) and issubclass(model, BaseModel):
            return model.model_validate(data if data is not None else {})
        return TypeAdapter(model).validate_python(data)
    except ValidationError as err:
        raise HttpError(400, f"Invalid {where} -- {_format(err, where)}") from None


def validate_empty_body(data: Any) -> None:
    if data not in (None, {}, b"", ""):
        raise HttpError(400, "Invalid body -- body: expected no body or {}")


def run_id_param(value: str) -> str:
    if not _UUID.match(value or ""):
        raise HttpError(400, "Invalid query -- id: must be a run id (UUID)")
    return value.lower()


class Query:
    """Strict query-string parsing: unknown keys are a 400."""

    def __init__(self, params: Any):
        self.params = dict(params)
        self.used: set[str] = set()

    def int(self, name: str, lo: int, hi: int, default: int | None) -> int | None:
        self.used.add(name)
        raw = self.params.get(name)
        if raw is None or raw == "":
            return default
        try:
            v = int(raw)
        except ValueError:
            raise HttpError(400, f"Invalid query -- {name}: expected number") from None
        if v < lo or v > hi:
            raise HttpError(400, f"Invalid query -- {name}: must be between {lo} and {hi}")
        return v

    def text(self, name: str) -> str | None:
        self.used.add(name)
        raw = (self.params.get(name) or "").strip()[:500]
        return raw or None

    def enum(self, name: str, allowed: tuple[str, ...], default: str | None) -> str | None:
        self.used.add(name)
        raw = self.params.get(name)
        if raw is None or raw == "":
            return default
        if raw not in allowed:
            raise HttpError(400, f"Invalid query -- {name}: must be one of {', '.join(allowed)}")
        return raw

    def done(self) -> None:
        extra = [k for k in self.params if k not in self.used]
        if extra:
            raise HttpError(400, "Invalid query -- query: unexpected key(s) " + ", ".join(f'"{k}"' for k in extra))
