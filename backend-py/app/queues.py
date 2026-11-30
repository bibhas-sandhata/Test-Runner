"""BullMQ queues. Existing names match the Node backend so in-flight jobs and the admin UI keep working."""

from __future__ import annotations

from dataclasses import dataclass

from bullmq import Queue

GENERATE_QUEUE = "redteam-generate"
# Single-turn tests: shards of ~25 tests, one promptfoo process per shard.
SHARD_QUEUE = "promptfoo-shards"
# Iterative attacks (jailbreak, jailbreak:tree, jailbreak:meta, best-of-n...): one test per job,
# because each test makes many calls and is best spread across workers.
ITERATIVE_QUEUE = "promptfoo-shards-iterative"
# Multi-turn attacks (crescendo, GOAT, hydra...): one test per job on their own queue so their
# long conversations never hold up the fast single-turn tests.
MULTITURN_QUEUE = "promptfoo-shards-multiturn"
# Pushes finished runs to the on-prem promptfoo Enterprise server (retried independently).
ENTERPRISE_PUSH_QUEUE = "enterprise-push"
# POSTs the signed JSON result of a finished run to its CI/CD callback URL.
CALLBACK_QUEUE = "run-callback"

# Short names used by WORKER_QUEUES and the Helm chart.
QUEUE_ALIASES = {
    "generate": GENERATE_QUEUE,
    "single": SHARD_QUEUE,
    "iterative": ITERATIVE_QUEUE,
    "multiturn": MULTITURN_QUEUE,
    "push": ENTERPRISE_PUSH_QUEUE,
    "callback": CALLBACK_QUEUE,
}


@dataclass
class Queues:
    generate: Queue
    shards: Queue
    iterative: Queue
    multiturn: Queue
    push: Queue
    callback: Queue

    def for_kind(self, kind: str | None) -> Queue:
        if kind == "multiturn":
            return self.multiturn
        if kind == "iterative":
            return self.iterative
        return self.shards

    @property
    def execution(self) -> tuple[Queue, ...]:
        return (self.shards, self.iterative, self.multiturn)

    def all(self) -> tuple[Queue, ...]:
        return (self.shards, self.iterative, self.multiturn, self.generate, self.push, self.callback)

    def by_name(self) -> dict[str, Queue]:
        return {q.name: q for q in self.all()}

    async def close(self) -> None:
        for q in self.all():
            await q.close()


def create_queues(redis_url: str) -> Queues:
    opts = {"connection": redis_url}
    return Queues(
        generate=Queue(GENERATE_QUEUE, opts),
        shards=Queue(SHARD_QUEUE, opts),
        iterative=Queue(ITERATIVE_QUEUE, opts),
        multiturn=Queue(MULTITURN_QUEUE, opts),
        push=Queue(ENTERPRISE_PUSH_QUEUE, opts),
        callback=Queue(CALLBACK_QUEUE, opts),
    )
