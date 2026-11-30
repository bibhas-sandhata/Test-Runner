"""Classifies each generated test case by how it executes, so it can go to the right queue.

The decision is made per test case from its `provider` field, not from the strategy name,
because promptfoo attaches a provider only when a test needs a live attacker at run time
(verified against promptfoo 0.126 `redteam/strategies`):

- no provider                                         -> "single"    (1 target call + grading)
- promptfoo:redteam:crescendo / goat / hydra / goblin /
  mischievous-user / custom / custom:<variant>         -> "multiturn" (a conversation)
- any other promptfoo:redteam:* provider (iterative,
  iterative:tree, iterative:meta, best-of-n,
  authoritative-markup-injection, ...)                 -> "iterative" (many one-shot calls)

A provider that is not a promptfoo red team attacker (e.g. a user-supplied test that pins a
different target) runs like a normal single-turn test. Strategies such as `layer` can produce
either kind; reading the provider of each test handles that without special cases.
"""

from __future__ import annotations

from typing import Any, Literal

TestKind = Literal["single", "iterative", "multiturn"]
KINDS: tuple[TestKind, ...] = ("single", "iterative", "multiturn")

REDTEAM_PROVIDER_PREFIX = "promptfoo:redteam:"
MULTI_TURN_PROVIDERS = ("crescendo", "goat", "hydra", "goblin", "mischievous-user", "custom")


def _provider_id(provider: Any) -> str | None:
    if isinstance(provider, str):
        return provider
    if isinstance(provider, dict) and isinstance(provider.get("id"), str):
        return provider["id"]
    return None


def classify_test(test: dict | None) -> TestKind:
    pid = _provider_id((test or {}).get("provider"))
    if not pid or not pid.startswith(REDTEAM_PROVIDER_PREFIX):
        return "single"
    name = pid[len(REDTEAM_PROVIDER_PREFIX):]
    if any(name == m or name.startswith(f"{m}:") for m in MULTI_TURN_PROVIDERS):
        return "multiturn"
    return "iterative"


def is_multi_turn_test(test: dict | None) -> bool:
    return classify_test(test) == "multiturn"
