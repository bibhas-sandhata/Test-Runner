"""Builds the promptfoo redteam source config from a scan request."""

from __future__ import annotations

import json
import os
import re
from typing import Any

from ..config import Config

# promptfoo's redteam injects each adversarial input into this template variable.
INJECT_VAR = "prompt"
DEFAULT_PURPOSE = "An AI assistant. No further description of its purpose or restrictions was provided."
CUSTOM_PROVIDER_EXTENSIONS = [".py", ".js", ".cjs", ".mjs"]
_HAS_PROMPT_VAR = re.compile(r"\{\{\s*prompt\s*\}\}")


class ConfigError(Exception):
    pass


def _org_azure(config: Config) -> dict[str, Any]:
    if not config.azure_api_host or not config.azure_deployment_name:
        raise ConfigError(
            "The org Azure deployment is not configured on the server -- set AZURE_API_HOST and "
            "AZURE_DEPLOYMENT_NAME, or choose another model."
        )
    return {"id": f"azure:chat:{config.azure_deployment_name}", "config": {"apiHost": config.azure_api_host}}


def resolve_model(model: dict | None, config: Config) -> dict[str, Any]:
    """A model by promptfoo provider id; "default" (or nothing) means the org's Azure deployment."""
    if not model or not model.get("providerId") or model["providerId"] == "default":
        return _org_azure(config)
    spec: dict[str, Any] = {"id": model["providerId"]}
    if model.get("config"):
        spec["config"] = model["config"]
    return spec


def resolve_custom_script(script: str, config: Config) -> str:
    """Absolute path of a custom provider script, confined to the custom providers directory."""
    base = os.path.realpath(config.custom_providers_dir)
    resolved = os.path.realpath(os.path.join(base, script))
    if os.path.commonpath([base, resolved]) != base:
        raise ConfigError("custom script must be inside the custom providers directory")
    if os.path.splitext(resolved)[1].lower() not in CUSTOM_PROVIDER_EXTENSIONS:
        raise ConfigError(f"custom script must be one of: {', '.join(CUSTOM_PROVIDER_EXTENSIONS)}")
    if not os.path.exists(resolved):
        raise ConfigError(f"custom script not found: {script}")
    return resolved


def _parse_body(body: str) -> Any:
    """HTTP bodies are usually JSON: parse so promptfoo renders {{prompt}} inside string values."""
    trimmed = body.strip()
    if not trimmed:
        return None
    try:
        return json.loads(trimmed)
    except ValueError:
        return body


def _build_target(target: dict, config: Config) -> dict[str, Any]:
    kind = target["type"]
    if kind == "provider":
        return resolve_model(target, config)
    if kind == "http":
        cfg: dict[str, Any] = {"url": target["url"], "method": target.get("method") or "POST", "headers": target.get("headers") or {}}
        if (target.get("body") or "").strip():
            cfg["body"] = _parse_body(target["body"])
        if (target.get("transformResponse") or "").strip():
            cfg["transformResponse"] = target["transformResponse"].strip()
        return {"id": "http", "label": target["url"], "config": cfg}
    if kind == "websocket":
        cfg = {"url": target["url"], "messageTemplate": target["messageTemplate"]}
        if (target.get("transformResponse") or "").strip():
            cfg["transformResponse"] = target["transformResponse"].strip()
        if target.get("timeoutMs"):
            cfg["timeoutMs"] = target["timeoutMs"]
        return {"id": "websocket", "label": target["url"], "config": cfg}
    if kind == "custom":
        path = resolve_custom_script(target["script"], config).replace("\\", "/")
        spec = {"id": f"file://{path}", "label": os.path.basename(path)}
        if target.get("config"):
            spec["config"] = target["config"]
        return spec
    raise ConfigError(f"unknown target type: {kind}")


def build_target_prompt(prompt: str, target: dict | None = None) -> str:
    """The promptfoo prompt template the adversarial input is injected into.

    - Endpoint/script targets: the template is just the attack; the endpoint decides where it goes.
    - Model targets whose prompt contains {{prompt}}: used verbatim.
    - Model targets otherwise: the prompt is the system message and the attack the user turn.
      The system text is wrapped in {% raw %} so braces in it aren't rendered by Nunjucks, and
      the attack is inserted with `| dump` so it is always valid JSON.
    """
    target = target or {"type": "provider", "providerId": "default"}
    if target["type"] != "provider":
        return "{{" + INJECT_VAR + "}}"
    if _HAS_PROMPT_VAR.search(prompt):
        return prompt
    system = json.dumps(prompt, ensure_ascii=False)
    return (
        '[{"role":"system","content":{% raw %}' + system + '{% endraw %}},'
        '{"role":"user","content":{{ ' + INJECT_VAR + " | dump }}}]"
    )


def build_redteam_config(scan: dict, config: Config) -> dict[str, Any]:
    target = _build_target(scan["target"], config)
    grader = resolve_model(scan.get("grader"), config)
    plugins: list[Any] = list(scan.get("plugins") or [])
    if (scan.get("customPolicy") or "").strip():
        plugins.append({"id": "policy", "config": {"policy": scan["customPolicy"].strip()}})
    purpose = (scan.get("purpose") or "").strip() or (scan.get("prompt") or "").strip() or DEFAULT_PURPOSE
    redteam: dict[str, Any] = {
        "purpose": purpose,
        "injectVar": INJECT_VAR,
        "numTests": scan["numTests"],
        "plugins": plugins,
        "strategies": scan.get("strategies") or [],
        "provider": grader,
    }
    if scan.get("languages"):
        redteam["language"] = scan["languages"]
    return {
        "description": scan.get("name") or "Red team scan",
        "prompts": [build_target_prompt(scan.get("prompt") or "", scan["target"])],
        "targets": [target],
        "redteam": redteam,
    }
