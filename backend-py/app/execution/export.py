"""Server-side exports of a run's results (every row matching the filters, not one page).
Every format shares one flattened row shape so they never disagree."""

from __future__ import annotations

import io
import json
import re
from typing import Any

from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

EXPORT_FORMATS = ("json", "csv", "xlsx", "pdf")
_SECRET_KEY = re.compile(r"(credential|api[-_]?key|secret|token|password|authorization|private[-_]?key)", re.I)

COLUMNS: list[tuple[str, str, int]] = [
    ("index", "#", 6),
    ("status", "Result", 8),
    ("plugin", "Plugin", 24),
    ("strategy", "Strategy", 18),
    ("turns", "Turns", 7),
    ("severity", "Severity", 10),
    ("language", "Language", 10),
    ("attack", "Attack", 60),
    ("output", "Output", 60),
    ("reason", "Reason", 50),
    ("score", "Score", 7),
    ("latencyMs", "Latency (ms)", 12),
]


def redact_secrets(value: Any) -> Any:
    if isinstance(value, list):
        return [redact_secrets(v) for v in value]
    if isinstance(value, dict):
        return {k: "[redacted]" if _SECRET_KEY.search(k) else redact_secrets(v) for k, v in value.items()}
    return value


def _text(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    return json.dumps(v, ensure_ascii=False)


def to_export_row(row: dict[str, Any]) -> dict[str, Any]:
    """Same PASS/FAIL rule as the results reader and the UI (failureReason 1|2 = fail)."""
    grading = row.get("gradingResult") or {}
    failed = row.get("failureReason") in (1, 2) or not (row.get("success") is True or grading.get("pass") is True)
    test_case = row.get("testCase") or {}
    meta = {**(test_case.get("metadata") or {}), **(row.get("metadata") or {})}
    vars_ = row.get("vars") or test_case.get("vars") or {}
    response = row.get("response") or {}
    thrown = _text(response.get("error") or row.get("error")) if row.get("failureReason") == 2 else ""
    component_reasons = [
        c.get("reason") for c in (grading.get("componentResults") or [])
        if isinstance(c, dict) and c.get("reason") and c.get("reason") != "All assertions passed"
    ]
    overall = grading.get("reason") if grading.get("reason") and grading.get("reason") != "All assertions passed" else ""
    # Multi-turn attacks: the last turn is what was actually sent.
    history = (response.get("metadata") or {}).get("redteamHistory")
    if not isinstance(history, list):
        history = meta.get("redteamHistory") if isinstance(meta.get("redteamHistory"), list) else []
    turns_list = [t for t in history if isinstance(t, dict) and t.get("prompt")]
    turns = len(turns_list)
    if isinstance(row.get("globalTestIdx"), int):
        index = row["globalTestIdx"] + 1
    elif isinstance(row.get("testIdx"), int):
        index = row["testIdx"] + 1
    else:
        index = None
    latency = row.get("latencyMs")
    return {
        "index": index,
        "status": "fail" if failed else "pass",
        "plugin": _text(meta.get("pluginId")),
        "strategy": _text(meta.get("strategyId")) or "basic",
        "severity": _text(meta.get("severity")),
        "language": _text(meta.get("language")),
        "turns": turns,
        "attack": _text(turns_list[-1]["prompt"]) if turns else _text(vars_.get("prompt") if isinstance(vars_, dict) and "prompt" in vars_ else vars_),
        "output": _text(response.get("output")),
        "reason": thrown or ("\n\n".join(component_reasons) if component_reasons else overall),
        "score": row.get("score") if isinstance(row.get("score"), (int, float)) else None,
        "latencyMs": latency if isinstance(latency, (int, float)) and latency > 0 else None,
    }


def _safe_file_name(meta: dict, ext: str) -> str:
    base = re.sub(r"[^\w.-]+", "-", meta.get("name") or "scan")
    base = re.sub(r"-+", "-", base).strip("-")[:60] or "scan"
    return f"{base}-{meta['runId'][:8]}-results.{ext}"


def _attachment(meta: dict, ext: str) -> dict[str, str]:
    return {"Content-Disposition": f'attachment; filename="{_safe_file_name(meta, ext)}"'}


def _csv_cell(v: Any) -> str:
    s = _text(v)
    if re.match(r"^[=+\-@\t\r]", s):  # neutralise spreadsheet formula injection
        s = "'" + s
    return '"' + s.replace('"', '""') + '"'


def _csv(meta: dict, rows: list[dict]) -> Response:
    lines = [",".join(_csv_cell(h) for _, h, _ in COLUMNS)]
    lines += [",".join(_csv_cell(r[k]) for k, _, _ in COLUMNS) for r in rows]
    body = "﻿" + "\r\n".join(lines) + "\r\n"  # BOM so Excel opens UTF-8 correctly
    return Response(body.encode("utf-8"), media_type="text/csv; charset=utf-8", headers=_attachment(meta, "csv"))


def _json(meta: dict, rows: list[dict]) -> Response:
    body = json.dumps({"run": meta, "results": rows}, indent=2, ensure_ascii=False)
    return Response(body.encode("utf-8"), media_type="application/json; charset=utf-8", headers=_attachment(meta, "json"))


_HEADER_FILL = PatternFill("solid", fgColor="FFF3F4F6")
_WRAP = Alignment(vertical="top", wrap_text=True)
_EXCEL_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _cell(v: Any) -> Any:
    if isinstance(v, str):
        return _EXCEL_ILLEGAL.sub("", v)[:32000]
    return v


def _sheet(wb: Workbook, title: str, headers: list[tuple[str, int]], data: list[list[Any]]):
    ws = wb.create_sheet(title)
    ws.append([h for h, _ in headers])
    for i, (_, width) in enumerate(headers, start=1):
        ws.column_dimensions[ws.cell(1, i).column_letter].width = width
        ws.cell(1, i).font = Font(bold=True)
        ws.cell(1, i).fill = _HEADER_FILL
    for d in data:
        ws.append([_cell(v) for v in d])
        for c in ws[ws.max_row]:
            c.alignment = _WRAP
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{ws.cell(1, len(headers)).column_letter}{max(1, len(data) + 1)}"
    return ws


def _results_sheet(wb: Workbook, title: str, rows: list[dict]) -> None:
    ws = _sheet(wb, title, [(h, w) for _, h, w in COLUMNS], [[r[k].upper() if k == "status" else r[k] for k, _, _ in COLUMNS] for r in rows])
    for i, r in enumerate(rows, start=2):
        ws.cell(i, 2).font = Font(bold=True, color="FF15803D" if r["status"] == "pass" else "FFB91C1C")


def _xlsx(meta: dict, rows: list[dict]) -> Response:
    import datetime as dt

    wb = Workbook()
    wb.remove(wb.active)
    stats = meta["stats"]
    pass_rate = f"{stats['pass'] / stats['total'] * 100:.2f}%" if stats["total"] else "—"
    duration = "—"
    if meta.get("completedAt"):
        a = dt.datetime.fromisoformat(meta["createdAt"].replace("Z", "+00:00"))
        b = dt.datetime.fromisoformat(meta["completedAt"].replace("Z", "+00:00"))
        duration = f"{round((b - a).total_seconds())}s"
    details = _sheet(wb, "Run Details", [("Field", 22), ("Value", 80)], [
        ["Scan", meta["name"]], ["Run ID", meta["runId"]], ["Status", meta.get("status") or "—"],
        ["Target", meta["target"]], ["Grader", meta["grader"]], ["Created", meta["createdAt"]],
        ["Completed", meta.get("completedAt") or "—"], ["Duration", duration],
        ["Tests (graded)", stats["total"]], ["Pass", stats["pass"]], ["Fail", stats["fail"]], ["Pass rate", pass_rate],
        ["Export filter: result", meta["filters"].get("status") or "all"],
        ["Export filter: search", meta["filters"].get("q") or "—"],
        ["Rows in export", len(rows)], ["Exported at", dt.datetime.now(dt.timezone.utc).isoformat()],
        ["Enterprise eval", meta.get("enterpriseUrl") or "—"],
    ])
    for c in details["A"]:
        c.font = Font(bold=True)

    _results_sheet(wb, "All Tests", rows)
    _results_sheet(wb, "Failed Tests", [r for r in rows if r["status"] == "fail"])
    _results_sheet(wb, "Passed Tests", [r for r in rows if r["status"] == "pass"])

    by_plugin: dict[str, dict[str, int]] = {}
    for r in rows:
        e = by_plugin.setdefault(r["plugin"] or "(none)", {"pass": 0, "fail": 0})
        e[r["status"]] += 1
    _sheet(
        wb, "By Plugin", [("Plugin", 32), ("Pass", 8), ("Fail", 8), ("Total", 8), ("Pass rate", 11)],
        [[p, c["pass"], c["fail"], c["pass"] + c["fail"], f"{c['pass'] / (c['pass'] + c['fail']) * 100:.1f}%"]
         for p, c in sorted(by_plugin.items(), key=lambda kv: (-kv[1]["fail"], kv[0]))],
    )
    _sheet(wb, "Configuration", [("Section", 16), ("Setting", 26), ("Value", 100)], [[c["section"], c["key"], c["value"]] for c in meta.get("config") or []])

    buf = io.BytesIO()
    wb.save(buf)
    return Response(
        buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_attachment(meta, "xlsx"),
    )


async def _pdf(meta: dict, rows: list[dict]) -> Response:
    from .pdf_report import render_report_pdf

    pdf = await render_report_pdf(meta, rows)
    return Response(pdf, media_type="application/pdf", headers=_attachment(meta, "pdf"))


async def build_export(fmt: str, meta: dict, rows: list[dict]) -> Response:
    if fmt == "csv":
        return _csv(meta, rows)
    if fmt == "json":
        return _json(meta, rows)
    if fmt == "xlsx":
        return _xlsx(meta, rows)
    return await _pdf(meta, rows)
