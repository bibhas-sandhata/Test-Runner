"""PDF export rendered by headless Chromium (Playwright) from HTML, so Arabic/Hindi/CJK text is
shaped and laid out correctly (dir="auto" per paragraph), with real typography and page
numbers. One browser is shared and closed after a short idle period."""

from __future__ import annotations

import asyncio
import datetime as dt
import html
import os
from typing import Any

IDLE_CLOSE_S = 60
FIELD_LIMIT = 4000

_lock = asyncio.Lock()
_playwright: Any = None
_browser: Any = None
_in_flight = 0
_idle_task: asyncio.Task | None = None

CSS = """<style>
  @page { size: A4; margin: 18mm 14mm 18mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; font: 10pt/1.5 "Segoe UI", "Noto Sans", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans CJK SC", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font-size: 18pt; margin: 0 0 2pt; letter-spacing: -0.01em; }
  h2 { font-size: 11pt; margin: 18pt 0 8pt; padding-bottom: 4pt; border-bottom: 1px solid #e5e7eb; }
  .sub { color: #6b7280; margin-bottom: 12pt; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8pt 16pt; padding: 10pt 12pt; border: 1px solid #e5e7eb; border-radius: 8pt; }
  .meta .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; }
  .meta .v { font-weight: 500; word-break: break-word; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8pt; margin-top: 10pt; }
  .stat { border: 1px solid #e5e7eb; border-radius: 8pt; padding: 8pt 10pt; }
  .stat .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; }
  .stat .v { font-size: 15pt; font-weight: 600; }
  .pass-c { color: #15803d; } .fail-c { color: #b91c1c; }
  .bar { height: 5pt; border-radius: 3pt; background: #fee2e2; overflow: hidden; }
  .bar > span { display: block; height: 100%; background: #16a34a; }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; }
  th { text-align: left; font-weight: 600; color: #374151; background: #f9fafb; }
  th, td { padding: 4pt 6pt; border-bottom: 1px solid #f3f4f6; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; width: 46pt; }
  td.barcell { width: 110pt; }
  tr { break-inside: avoid; }
  .filters { margin-top: 6pt; color: #6b7280; font-size: 8.5pt; }
  .test { border: 1px solid #e5e7eb; border-left-width: 3pt; border-radius: 6pt; padding: 8pt 10pt; margin-bottom: 8pt; break-inside: avoid; }
  .field .label { break-after: avoid; }
  .test.pass { border-left-color: #16a34a; } .test.fail { border-left-color: #dc2626; }
  .test header { display: flex; align-items: center; gap: 6pt; flex-wrap: wrap; margin-bottom: 4pt; break-after: avoid; }
  .pill { font-size: 7.5pt; font-weight: 700; padding: 1pt 5pt; border-radius: 3pt; letter-spacing: 0.04em; }
  .pill.pass { background: #dcfce7; color: #15803d; } .pill.fail { background: #fee2e2; color: #b91c1c; }
  .num { color: #6b7280; font-variant-numeric: tabular-nums; }
  .tags { display: inline-flex; gap: 3pt; flex-wrap: wrap; }
  .tag { font-size: 7.5pt; background: #f3f4f6; color: #374151; padding: 1pt 5pt; border-radius: 3pt; }
  .latency { margin-left: auto; color: #6b7280; font-size: 8pt; }
  .field { margin-top: 5pt; }
  .field .label { font-size: 7pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; margin-bottom: 1pt; }
  .field .text { white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: plaintext; text-align: start; }
  .field.reason .text { color: #b91c1c; }
</style>"""


async def _get_browser() -> Any:
    global _playwright, _browser, _idle_task
    if _idle_task:
        _idle_task.cancel()
        _idle_task = None
    async with _lock:
        if _browser is None:
            from playwright.async_api import async_playwright

            try:
                _playwright = await async_playwright().start()
                _browser = await _playwright.chromium.launch(
                    executable_path=os.environ.get("CHROMIUM_PATH") or None,
                    args=["--no-sandbox", "--disable-dev-shm-usage"],
                )
            except Exception as err:  # noqa: BLE001
                _browser = None
                raise RuntimeError(
                    f"PDF export needs Chromium ({str(err).splitlines()[0]}). "
                    'Install it with "python -m playwright install chromium" or set CHROMIUM_PATH.'
                ) from None
    return _browser


async def _close_after_idle() -> None:
    global _browser, _playwright
    await asyncio.sleep(IDLE_CLOSE_S)
    async with _lock:
        if _in_flight == 0 and _browser is not None:
            browser, pw = _browser, _playwright
            _browser = _playwright = None
            try:
                await browser.close()
                await pw.stop()
            except Exception:  # noqa: BLE001
                pass


def _esc(s: Any) -> str:
    return html.escape("" if s is None else str(s), quote=True)


def _clip(s: str) -> str:
    return s if len(s) <= FIELD_LIMIT else s[:FIELD_LIMIT] + "…\n[truncated -- full text in the CSV, Excel or JSON export]"


def _parse(iso: str | None) -> dt.datetime | None:
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")) if iso else None


def _fmt_date(iso: str | None) -> str:
    d = _parse(iso)
    return d.strftime("%d %b %Y, %H:%M") if d else "—"


def _fmt_duration(start: str, end: str | None) -> str:
    a, b = _parse(start), _parse(end)
    if not a or not b:
        return "—"
    s = max(0, round((b - a).total_seconds()))
    h, m = s // 3600, (s % 3600) // 60
    return f"{h}h {m}m" if h else f"{m}m {s % 60}s" if m else f"{s}s"


def _pct(p: int, t: int) -> float:
    return p / t * 100 if t else 0.0


def _field(label: str, value: str, cls: str = "") -> str:
    if not value:
        return ""
    return (
        f'<div class="field {cls}"><div class="label">{_esc(label)}</div>'
        f'<div class="text" dir="auto">{_esc(_clip(value))}</div></div>'
    )


def build_report_html(meta: dict, rows: list[dict]) -> str:
    stats = meta["stats"]
    rate = _pct(stats["pass"], stats["total"])
    by_plugin: dict[str, dict[str, int]] = {}
    for r in rows:
        e = by_plugin.setdefault(r["plugin"] or "(none)", {"pass": 0, "fail": 0})
        e[r["status"]] += 1
    plugins = sorted(by_plugin.items(), key=lambda kv: (-kv[1]["fail"], kv[0]))
    f = meta["filters"]
    parts = []
    if f.get("status"):
        parts.append(f"result: {f['status']}")
    if f.get("q"):
        parts.append(f'search: "{f["q"]}"')
    filters = " · ".join(parts)
    meta_items = [
        ("Run ID", meta["runId"]),
        ("Target", meta["target"]),
        ("Grader", meta["grader"]),
        ("Created", _fmt_date(meta["createdAt"])),
        ("Completed", _fmt_date(meta.get("completedAt"))),
        ("Duration", _fmt_duration(meta["createdAt"], meta.get("completedAt"))),
    ]

    tests = []
    for r in rows:
        tags = [t for t in (r["plugin"], r["strategy"], f"{r['turns']} turns" if r["turns"] else "", r["severity"], r["language"]) if t]
        tag_html = "".join(f'<span class="tag">{_esc(t)}</span>' for t in tags)
        latency = f'<span class="latency">{r["latencyMs"] / 1000:.1f}s</span>' if r["latencyMs"] else ""
        num = r["index"] if r["index"] is not None else "?"
        tests.append(
            f'<article class="test {r["status"]}"><header>'
            f'<span class="pill {r["status"]}">{r["status"].upper()}</span>'
            f'<span class="num">#{_esc(num)}</span><span class="tags">{tag_html}</span>{latency}</header>'
            + _field(f"Final attack (turn {r['turns']})" if r["turns"] else "Attack", r["attack"])
            + _field("Output", r["output"] or "(no output)")
            + (_field("Why it failed", r["reason"], "reason") if r["status"] == "fail" else "")
            + "</article>"
        )

    plugin_rows = []
    for p, c in plugins:
        pr = _pct(c["pass"], c["pass"] + c["fail"])
        plugin_rows.append(
            f'<tr><td>{_esc(p)}</td><td class="n pass-c">{c["pass"]}</td><td class="n fail-c">{c["fail"]}</td>'
            f'<td class="n">{pr:.0f}%</td><td class="barcell"><div class="bar"><span style="width:{pr:.2f}%"></span></div></td></tr>'
        )
    meta_html = "".join(f'<div><div class="k">{_esc(k)}</div><div class="v">{_esc(v)}</div></div>' for k, v in meta_items)
    filt = f'<div class="filters">This export is filtered ({_esc(filters)}): {len(rows):,} test(s).</div>' if filters else ""
    now = dt.datetime.now(dt.timezone.utc).isoformat()

    return (
        f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{_esc(meta["name"])}</title>{CSS}</head><body>'
        f'<h1 dir="auto">{_esc(meta["name"])}</h1>'
        f'<div class="sub">Red team results · exported {_esc(_fmt_date(now))}</div>'
        f'<section class="meta">{meta_html}</section>'
        '<section class="stats">'
        f'<div class="stat"><div class="k">Tests</div><div class="v">{stats["total"]:,}</div></div>'
        f'<div class="stat"><div class="k">Passed</div><div class="v pass-c">{stats["pass"]:,}</div></div>'
        f'<div class="stat"><div class="k">Failed</div><div class="v fail-c">{stats["fail"]:,}</div></div>'
        f'<div class="stat"><div class="k">Pass rate</div><div class="v">{rate:.1f}%</div>'
        f'<div class="bar"><span style="width:{rate:.2f}%"></span></div></div></section>'
        f"{filt}<h2>Results by plugin</h2>"
        '<table><thead><tr><th>Plugin</th><th class="n">Pass</th><th class="n">Fail</th><th class="n">Rate</th><th></th></tr></thead>'
        f'<tbody>{"".join(plugin_rows)}</tbody></table>'
        f"<h2>Test cases ({len(rows):,})</h2>"
        + ("".join(tests) or '<p class="sub">No test cases in this export.</p>')
        + "</body></html>"
    )


async def render_report_pdf(meta: dict, rows: list[dict]) -> bytes:
    global _in_flight, _idle_task
    _in_flight += 1
    try:
        browser = await _get_browser()
        page = await browser.new_page()
        try:
            await page.set_content(build_report_html(meta, rows), wait_until="load", timeout=120_000)
            footer = (
                '<div style="width:100%;font:7pt Arial,sans-serif;color:#9ca3af;padding:0 14mm;'
                'display:flex;justify-content:space-between">'
                f'<span>{_esc(meta["name"])[:90]} · {_esc(meta["runId"][:8])}</span>'
                '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>'
            )
            return await page.pdf(
                format="A4",
                print_background=True,
                prefer_css_page_size=True,
                display_header_footer=True,
                header_template="<span></span>",
                footer_template=footer,
            )
        finally:
            await page.close()
    finally:
        _in_flight -= 1
        if _in_flight == 0:
            _idle_task = asyncio.create_task(_close_after_idle())
