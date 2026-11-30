"""The single place environment variables are read. Everything else takes `Config`."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Literal

Role = Literal["all", "api", "worker"]
AuthMode = Literal["none", "oidc", "proxy"]


def _int(name: str, fallback: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return fallback
    try:
        return int(raw)
    except ValueError:
        return fallback


def _bool(name: str, fallback: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return fallback
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _list(name: str) -> list[str]:
    return [v.strip() for v in os.environ.get(name, "").split(",") if v.strip()]


@dataclass(frozen=True)
class EnterpriseConfig:
    """On-prem promptfoo Enterprise: login + results store. Evals never run there."""

    api_key: str
    api_url: str  # PROMPTFOO_CLOUD_API_URL -- the Enterprise API host
    app_url: str  # PROMPTFOO_REMOTE_APP_BASE_URL -- where shared evals are viewed
    team: str
    push_results: bool

    @property
    def enabled(self) -> bool:
        return bool(self.api_key and self.api_url)


@dataclass(frozen=True)
class AuthConfig:
    mode: AuthMode
    oidc_issuer: str
    oidc_audience: str
    oidc_jwks_url: str
    proxy_user_header: str
    # "name:key" pairs for service callers (CI) -- sent as X-API-Key.
    api_keys: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class RateLimitConfig:
    # BullMQ worker limiter: at most `max` shard jobs started per `duration_ms`, shared via Redis.
    shard_jobs_max: int
    shard_jobs_duration_ms: int
    # Redis token buckets checked by the promptfoo hook before every test case (0 = off).
    requests_per_minute: int
    tokens_per_minute: int
    # Model calls one test case costs against the RPM bucket (target + grader ~ 2).
    calls_per_test: int
    # A shard whose tests still hit 429 after retries goes back to the queue this many times.
    max_rate_limited_requeues: int
    requeue_delay_ms: int


@dataclass(frozen=True)
class CallbackConfig:
    """CI/CD callback: a signed JSON POST of a finished run's result to the URL given on the scan."""

    # HMAC-SHA256 key for X-TestRunner-Signature. Required for callbacks to be accepted.
    secret: str
    # Hosts a callback may target ("ci.example.com" exact, ".example.com" any subdomain). Empty
    # means callbacks are refused: an open list would let callers make the backend call
    # arbitrary internal URLs (SSRF).
    allowed_hosts: list[str]
    allow_http: bool
    timeout_ms: int
    max_attempts: int

    @property
    def enabled(self) -> bool:
        return bool(self.secret and self.allowed_hosts)

    def host_allowed(self, host: str) -> bool:
        host = (host or "").lower().rstrip(".")
        for h in self.allowed_hosts:
            h = h.lower()
            if (h.startswith(".") and (host.endswith(h) or host == h[1:])) or host == h:
                return True
        return False


@dataclass(frozen=True)
class Config:
    role: Role
    port: int
    database_url: str
    redis_url: str
    runs_base_dir: str
    cors_origins: list[str]
    custom_providers_dir: str
    azure_api_host: str
    azure_deployment_name: str

    # promptfoo CLI: the command (list) that runs it, and per-worker state.
    promptfoo_cmd: list[str]
    worker_state_dir: str
    disable_remote_generation: bool

    default_shard_size: int
    default_per_shard_concurrency: int
    default_max_attempts_per_shard: int
    default_shard_timeout_ms: int

    shard_worker_concurrency: int
    multi_turn_shard_size: int
    multi_turn_worker_concurrency: int
    multi_turn_shard_timeout_ms: int
    iterative_shard_size: int
    iterative_worker_concurrency: int
    iterative_shard_timeout_ms: int
    # Which queues this process consumes (WORKER_QUEUES, short names); lets each queue run in
    # its own autoscaled deployment.
    worker_queues: list[str]
    # How long a job waits before re-checking when its run is at its worker limit.
    run_slot_wait_ms: int
    generate_worker_concurrency: int
    generate_max_concurrency: int
    generate_timeout_ms: int
    test_retry_rounds: int

    cache: bool
    enterprise: EnterpriseConfig
    auth: AuthConfig
    rate_limit: RateLimitConfig
    callback: CallbackConfig
    # Public UI base URL, used for links in callbacks (optional).
    public_ui_url: str


def _default_promptfoo_cmd() -> list[str]:
    """`node <entrypoint>` of the locally installed promptfoo, else `promptfoo` on PATH."""
    explicit = os.environ.get("PROMPTFOO_CMD", "").strip()
    if explicit:
        return explicit.split()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    entry = os.path.join(here, "node_modules", "promptfoo", "dist", "src", "entrypoint.js")
    if os.path.exists(entry):
        return ["node", entry]
    return ["promptfoo"]


def _parse_api_keys(raw: list[str]) -> dict[str, str]:
    keys: dict[str, str] = {}
    for i, item in enumerate(raw):
        name, sep, key = item.partition(":")
        if sep and key:
            keys[key] = name
        else:
            keys[item] = f"service-{i + 1}"
    return keys


ALL_WORKER_QUEUES = ["generate", "single", "iterative", "multiturn", "push", "callback"]


def _worker_queues() -> list[str]:
    chosen = [q.lower() for q in _list("WORKER_QUEUES")]
    if not chosen or "all" in chosen:
        return list(ALL_WORKER_QUEUES)
    unknown = [q for q in chosen if q not in ALL_WORKER_QUEUES]
    if unknown:
        raise ValueError(f"WORKER_QUEUES: unknown queue(s) {', '.join(unknown)}; use {', '.join(ALL_WORKER_QUEUES)} or all")
    return chosen


def load_config() -> Config:
    role = os.environ.get("ROLE", "all")
    auth_mode = os.environ.get("AUTH_MODE", "none").strip().lower()
    return Config(
        role=role if role in ("all", "api", "worker") else "all",  # type: ignore[arg-type]
        port=_int("PORT", 4100),
        database_url=os.environ.get("DATABASE_URL", "postgres://testrunner:testrunner@localhost:5432/test_runner"),
        redis_url=os.environ.get("REDIS_URL", "redis://localhost:6379"),
        runs_base_dir=os.path.abspath(os.environ.get("RUNS_BASE_DIR", "./runs")),
        cors_origins=_list("CORS_ORIGIN"),
        custom_providers_dir=os.path.abspath(os.environ.get("CUSTOM_PROVIDERS_DIR", "./configs")),
        azure_api_host=os.environ.get("AZURE_API_HOST", ""),
        azure_deployment_name=os.environ.get("AZURE_DEPLOYMENT_NAME", ""),
        promptfoo_cmd=_default_promptfoo_cmd(),
        worker_state_dir=os.path.abspath(os.environ.get("WORKER_STATE_DIR", os.path.join(os.environ.get("TMPDIR", "/tmp"), "promptfoo-workers"))),
        disable_remote_generation=_bool("PROMPTFOO_DISABLE_REMOTE_GENERATION", False),
        default_shard_size=_int("DEFAULT_SHARD_SIZE", 25),
        default_per_shard_concurrency=_int("DEFAULT_PER_SHARD_CONCURRENCY", 8),
        default_max_attempts_per_shard=_int("DEFAULT_MAX_ATTEMPTS_PER_SHARD", 3),
        default_shard_timeout_ms=_int("DEFAULT_SHARD_TIMEOUT_MS", 30 * 60 * 1000),
        shard_worker_concurrency=_int("SHARD_WORKER_CONCURRENCY", 4),
        multi_turn_shard_size=_int("MULTITURN_SHARD_SIZE", 1),
        multi_turn_worker_concurrency=_int("MULTITURN_WORKER_CONCURRENCY", 8),
        multi_turn_shard_timeout_ms=_int("MULTITURN_SHARD_TIMEOUT_MS", 60 * 60 * 1000),
        iterative_shard_size=_int("ITERATIVE_SHARD_SIZE", 1),
        iterative_worker_concurrency=_int("ITERATIVE_WORKER_CONCURRENCY", 8),
        iterative_shard_timeout_ms=_int("ITERATIVE_SHARD_TIMEOUT_MS", 30 * 60 * 1000),
        worker_queues=_worker_queues(),
        run_slot_wait_ms=_int("RUN_SLOT_WAIT_MS", 5000),
        generate_worker_concurrency=_int("GENERATE_WORKER_CONCURRENCY", 2),
        generate_max_concurrency=_int("GENERATE_MAX_CONCURRENCY", 8),
        generate_timeout_ms=_int("GENERATE_TIMEOUT_MS", 30 * 60 * 1000),
        test_retry_rounds=_int("TEST_RETRY_ROUNDS", 3),
        cache=_bool("PROMPTFOO_CACHE", True) and _bool("PROMPTFOO_EVAL_CACHE", True),
        enterprise=EnterpriseConfig(
            api_key=os.environ.get("PROMPTFOO_API_KEY", ""),
            api_url=os.environ.get("PROMPTFOO_CLOUD_API_URL", "").rstrip("/"),
            app_url=os.environ.get("PROMPTFOO_REMOTE_APP_BASE_URL", "").rstrip("/"),
            team=os.environ.get("PROMPTFOO_TEAM", ""),
            push_results=_bool("ENTERPRISE_PUSH_RESULTS", True),
        ),
        auth=AuthConfig(
            mode=auth_mode if auth_mode in ("none", "oidc", "proxy") else "none",  # type: ignore[arg-type]
            oidc_issuer=os.environ.get("AUTH_OIDC_ISSUER", "").rstrip("/"),
            oidc_audience=os.environ.get("AUTH_OIDC_AUDIENCE", ""),
            oidc_jwks_url=os.environ.get("AUTH_OIDC_JWKS_URL", ""),
            proxy_user_header=os.environ.get("AUTH_PROXY_USER_HEADER", "X-Forwarded-Email"),
            api_keys=_parse_api_keys(_list("API_KEYS")),
        ),
        rate_limit=RateLimitConfig(
            shard_jobs_max=_int("SHARD_LIMITER_MAX", 0),
            shard_jobs_duration_ms=_int("SHARD_LIMITER_DURATION_MS", 1000),
            requests_per_minute=_int("MODEL_RPM", 0),
            tokens_per_minute=_int("MODEL_TPM", 0),
            calls_per_test=_int("MODEL_CALLS_PER_TEST", 2),
            max_rate_limited_requeues=_int("MAX_RATE_LIMITED_REQUEUES", 10),
            requeue_delay_ms=_int("RATE_LIMITED_REQUEUE_DELAY_MS", 30_000),
        ),
        callback=CallbackConfig(
            secret=os.environ.get("CALLBACK_SECRET", ""),
            allowed_hosts=_list("CALLBACK_ALLOWED_HOSTS"),
            allow_http=_bool("CALLBACK_ALLOW_HTTP", False),
            timeout_ms=_int("CALLBACK_TIMEOUT_MS", 15_000),
            max_attempts=_int("CALLBACK_MAX_ATTEMPTS", 6),
        ),
        public_ui_url=os.environ.get("PUBLIC_UI_URL", "").rstrip("/"),
    )
