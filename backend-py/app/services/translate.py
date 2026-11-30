"""Translate test-case text (attacks, outputs, grader reasons) to English for reviewers.

Machine translation via deep-translator's Google backend (source language auto-detected), no
LLM involved. Note: the text is sent to Google's public translate endpoint -- set
TRANSLATE_DISABLED=true where data must stay inside the network. Translations are cached in
Redis per text for 30 days, so each distinct text is translated once."""

from __future__ import annotations

import asyncio
import hashlib
import os

from ..cache import TTL, Cache
from ..errors import backoff_ms, classify_error

MAX_TEXT_CHARS = 5000
MAX_BATCH = 50


def _key(text: str) -> str:
    return "translate:en:" + hashlib.sha256(text.encode()).hexdigest()


def _translate_sync(texts: list[str]) -> list[str]:
    from deep_translator import GoogleTranslator

    tr = GoogleTranslator(source="auto", target="en")
    out = []
    for t in texts:
        try:
            out.append(tr.translate(t[:MAX_TEXT_CHARS]) or t)
        except Exception as err:  # noqa: BLE001
            if classify_error(str(err)) == "permanent":
                raise
            raise RuntimeError(str(err)) from None
    return out


async def _translate_batch(texts: list[str]) -> list[str]:
    attempt = 0
    while True:
        try:
            return await asyncio.to_thread(_translate_sync, texts)
        except Exception as err:  # noqa: BLE001
            if attempt >= 2 or classify_error(str(err)) == "permanent":
                raise RuntimeError(f"translation failed: {err}") from None
            attempt += 1
            await asyncio.sleep(backoff_ms(attempt, 1000, 8000) / 1000)


async def translate_texts(cache: Cache, texts: list[str]) -> list[str]:
    if os.environ.get("TRANSLATE_DISABLED", "").lower() in ("1", "true", "yes"):
        raise RuntimeError("translation is disabled on this server (TRANSLATE_DISABLED)")
    if len(texts) > MAX_BATCH:
        raise RuntimeError(f"at most {MAX_BATCH} texts per request")
    unique = list(dict.fromkeys(t for t in texts if isinstance(t, str) and t.strip()))
    known: dict[str, str] = {}
    for t, hit in zip(unique, await cache.get_many([_key(t) for t in unique])):
        if hit is not None:
            known[t] = hit
    todo = [t for t in unique if t not in known]
    if todo:
        out = await _translate_batch(todo)
        known.update(zip(todo, out))
        await cache.set_many([(_key(t), o) for t, o in zip(todo, out)], TTL.translation)
    return [known.get(t, t) if isinstance(t, str) and t.strip() else t for t in texts]
