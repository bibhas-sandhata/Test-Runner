"""Failure classification so retries are spent only where they can help.

transient -> worth retrying with backoff (rate limits, timeouts, 5xx, network blips)
permanent -> retrying can't succeed (bad request/config, auth, not found); fail fast
"""

from __future__ import annotations

import random
import re
from typing import Literal

ErrorClass = Literal["transient", "permanent"]

_TRANSIENT = [
    re.compile(r"\b(408|425|429|500|502|503|504|520|521|522|523|524|529)\b"),
    re.compile(r"rate[ -]?limit|too many requests|quota exceeded|resource[_ ]exhausted|throttl", re.I),
    re.compile(r"timed? ?out|timeout|deadline exceeded|ETIMEDOUT|ESOCKETTIMEDOUT", re.I),
    re.compile(r"ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|network error|fetch failed", re.I),
    re.compile(r"overloaded|temporarily unavailable|service unavailable|internal server error|bad gateway|try again", re.I),
]
_PERMANENT = [
    re.compile(r"\b(400|401|403|404|405|413|415|422)\b"),
    re.compile(r"invalid (json )?payload|invalid request|invalid argument|unknown name|cannot find field|unrecognized|malformed", re.I),
    re.compile(r"authentication failed|unauthori[sz]ed|forbidden|permission denied|invalid api key|api key not valid|credentials?", re.I),
    re.compile(r"not found|does not exist|no such (model|deployment)|model .* not (found|supported)", re.I),
    re.compile(r"is required|must be|not configured|missing (config|parameter)", re.I),
]
_RATE_LIMIT = re.compile(r"\b429\b|rate[ -]?limit|too many requests|quota exceeded|resource[_ ]exhausted|throttl", re.I)


def classify_error(message: str | None) -> ErrorClass:
    """Transient wins over permanent when both match ("429 ... invalid quota" is a rate limit).
    Unknown errors are assumed transient so a novel blip doesn't kill a long scan."""
    m = message or ""
    if any(r.search(m) for r in _TRANSIENT):
        return "transient"
    if any(r.search(m) for r in _PERMANENT):
        return "permanent"
    return "transient"


def is_rate_limit(message: str | None) -> bool:
    return bool(_RATE_LIMIT.search(message or ""))


def backoff_ms(attempt: int, base_ms: int = 2000, cap_ms: int = 60_000) -> int:
    """Exponential backoff with jitter: random in [ceiling/2, ceiling]."""
    ceiling = min(cap_ms, base_ms * 2**attempt)
    return int(ceiling / 2 + random.random() * (ceiling / 2))
