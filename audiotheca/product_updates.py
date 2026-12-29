"""Update checks per product: is there a newer version of a plugin or app you have installed?

Each product in the Plugin Ledger can be given a *source* for its latest
version:

* ``github``: ``owner/repo``; the newest GitHub release (pre-releases skipped
  unless asked for);
* ``page``: an HTTPS page (a vendor's download or changelog page) and,
  optionally, a regular expression whose first group is the version; without
  one, the highest version number near the product's name is used;
* ``feed``: an RSS or Atom feed; the newest entry naming the product;
* ``manual``: a version you type, for vendors with nothing to read.

A check compares that with the installed version and lists products with an
update, with a link to the release. Checks run on demand or on their own
schedule, respect the air-gap setting, and only fetch over HTTPS from public
hosts.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from audiotheca.local_storage import read_json, write_json
from audiotheca.scheduler import next_run, parse_cron

SOURCE_KINDS = ("github", "page", "feed", "manual")
SUGGESTIONS = {
    "surgext": {"kind": "github", "ref": "surge-synthesizer/surge"},
    "dexed": {"kind": "github", "ref": "asb2m10/dexed"},
    "cardinal": {"kind": "github", "ref": "DISTRHO/Cardinal"},
    "odin2": {"kind": "github", "ref": "TheWaveWarden/odin2"},
    "chowtapemodel": {"kind": "github", "ref": "jatinchowdhury18/AnalogTapeModel"},
    "vaporizer2": {"kind": "github", "ref": "VASTDynamics/Vaporizer2"},
}
_VERSION = re.compile(r"(?<![\d.])v?(\d+(?:\.\d+){1,3})(?![\d.])")
_REPO = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")
MAX_BYTES = 3 * 1024 * 1024
_lock = threading.Lock()
Fetcher = Callable[[str, dict[str, str]], bytes]


class UpdateError(Exception):
    pass


def _default_fetch(url: str, headers: dict[str, str]) -> bytes:
    from urllib.request import Request

    from api.security import open_outbound_url

    with open_outbound_url(Request(url, headers=headers), timeout=20) as resp:  # https only, public hosts
        return resp.read(MAX_BYTES + 1)


_fetch: Fetcher = _default_fetch


def set_fetcher(fetcher: Fetcher | None) -> None:
    global _fetch
    _fetch = fetcher or _default_fetch


def store_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "product_updates.json"


def load() -> dict[str, Any]:
    return read_json(store_path(), {"sources": {}, "results": {}, "cron": "0 9 * * 1", "enabled": False,
                                    "checked_at": None})


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _vtuple(text: str | None) -> tuple[int, ...]:
    match = _VERSION.search(text or "")
    return tuple(int(p) for p in match.group(1).split(".")) if match else ()


def inventory() -> list[dict[str, Any]]:
    from audiotheca import plugin_ledger

    best: dict[str, dict[str, Any]] = {}
    for row in plugin_ledger._load()["inventory"]:  # noqa: SLF001 - read-only view
        key = row.get("key") or f"{_squash(row.get('vendor', ''))}:{_squash(row.get('product', ''))}"
        if key not in best or _vtuple(row.get("version")) > _vtuple(best[key].get("version")):
            best[key] = {"key": key, "vendor": row.get("vendor", ""), "product": row.get("product", ""),
                         "version": row.get("version", ""), "formats": set()}
        best[key]["formats"].add(row.get("format", ""))
    return [{**v, "formats": sorted(f for f in v["formats"] if f)} for v in best.values()]


def clean_source(payload: dict[str, Any]) -> dict[str, Any]:
    kind = payload.get("kind")
    if kind not in SOURCE_KINDS:
        raise UpdateError(f"kind must be one of {', '.join(SOURCE_KINDS)}")
    source: dict[str, Any] = {"kind": kind}
    ref = str(payload.get("ref") or "").strip()
    if kind == "github":
        if not _REPO.match(ref):
            raise UpdateError("A GitHub source looks like owner/repo")
        source["ref"] = ref
        source["prerelease"] = bool(payload.get("prerelease"))
    elif kind in {"page", "feed"}:
        parsed = urllib.parse.urlparse(ref)
        if parsed.scheme != "https" or not parsed.hostname:
            raise UpdateError("Use an https:// address")
        source["ref"] = ref
        pattern = str(payload.get("pattern") or "").strip()
        if pattern:
            try:
                compiled = re.compile(pattern)
            except re.error as exc:
                raise UpdateError(f"The pattern is not a valid regular expression: {exc}") from exc
            if compiled.groups < 1:
                raise UpdateError("The pattern needs one (group) around the version")
            source["pattern"] = pattern[:300]
    else:
        if not _vtuple(str(payload.get("version") or "")):
            raise UpdateError("Type the latest version, for example 2.4.1")
        source["version"] = str(payload["version"]).strip()[:40]
        source["ref"] = str(payload.get("url") or "")[:400]
    return source


def set_source(key: str, payload: dict[str, Any] | None) -> dict[str, Any]:
    with _lock:
        data = load()
        if payload is None:
            data["sources"].pop(key, None)
            data["results"].pop(key, None)
        else:
            data["sources"][key] = clean_source(payload)
        write_json(store_path(), data)
    return data["sources"].get(key, {})


def save_schedule(enabled: bool, cron: str) -> dict[str, Any]:
    parse_cron(cron)
    with _lock:
        data = load()
        data["enabled"], data["cron"] = bool(enabled), cron
        write_json(store_path(), data)
    return {"enabled": data["enabled"], "cron": data["cron"]}


def _text(raw: bytes) -> str:
    text = raw[:MAX_BYTES].decode("utf-8", "replace")
    return re.sub(r"<script.*?</script>|<style.*?</style>|<[^>]+>", " ", text, flags=re.S | re.I)


def latest(source: dict[str, Any], product: str) -> dict[str, Any]:
    from audiotheca.runtime_policy import outbound_allowed

    kind = source["kind"]
    if kind == "manual":
        return {"version": source["version"], "url": source.get("ref") or None}
    if not outbound_allowed():
        raise UpdateError("Online checks are off (air-gap mode)")
    if kind == "github":
        url = f"https://api.github.com/repos/{source['ref']}/releases?per_page=20"
        releases = json.loads(_fetch(url, {"Accept": "application/vnd.github+json", "User-Agent": "Audiotheca"}))
        for release in releases if isinstance(releases, list) else []:
            if release.get("draft") or (release.get("prerelease") and not source.get("prerelease")):
                continue
            version = _vtuple(release.get("tag_name")) or _vtuple(release.get("name"))
            if version:
                return {"version": ".".join(map(str, version)), "url": release.get("html_url"),
                        "date": release.get("published_at")}
        raise UpdateError("No releases with a version number")
    raw = _fetch(source["ref"], {"User-Agent": "Audiotheca"})
    if kind == "feed":
        from audiotheca.release_monitor import parse_feed

        want = _squash(product)
        for entry in parse_feed(raw):
            if want and want in _squash(entry.get("title", "")) and _vtuple(entry.get("title")):
                return {"version": ".".join(map(str, _vtuple(entry["title"]))), "url": entry.get("link"),
                        "date": entry.get("published")}
        raise UpdateError("No feed entry names this product with a version")
    text = _text(raw)
    if source.get("pattern"):
        match = re.search(source["pattern"], text)
        if not match or not _vtuple(match.group(1)):
            raise UpdateError("The pattern found no version on the page")
        return {"version": ".".join(map(str, _vtuple(match.group(1)))), "url": source["ref"]}
    found: list[tuple[int, ...]] = []
    words = [w for w in re.split(r"\s+", product.strip()) if w]
    for match in re.finditer(re.escape(words[0]) if words else r"$^", text, re.I):
        window = text[match.start():match.start() + 120]
        found += [tuple(int(p) for p in m.group(1).split(".")) for m in _VERSION.finditer(window)]
    found = [v for v in found if v and v[0] < 1000]
    if not found:
        raise UpdateError("No version found near the product name; add a pattern")
    return {"version": ".".join(map(str, max(found))), "url": source["ref"]}


def check(keys: list[str] | None = None) -> dict[str, Any]:
    data = load()
    products = {p["key"]: p for p in inventory()}
    results = dict(data["results"])
    for key, source in data["sources"].items():
        if keys and key not in keys:
            continue
        product = products.get(key, {"product": key.split(":")[-1], "version": ""})
        row: dict[str, Any] = {"checked_at": time.time(), "installed": product.get("version", "")}
        try:
            info = latest(source, product.get("product", ""))
            row.update(info)
            have, new = _vtuple(row["installed"]), _vtuple(info["version"])
            row["status"] = "unknown" if not have else ("update" if new > have else "current")
        except (UpdateError, ValueError, OSError) as exc:
            row.update({"status": "error", "error": str(exc)[:300]})
        results[key] = row
    with _lock:
        fresh = load()
        fresh["results"].update(results)
        fresh["checked_at"] = time.time()
        write_json(store_path(), fresh)
    updates = [k for k, r in results.items() if r.get("status") == "update"]
    return {"checked": len([k for k in data["sources"] if not keys or k in keys]), "updates": len(updates)}


def overview() -> dict[str, Any]:
    data = load()
    rows = []
    for product in inventory():
        key = product["key"]
        source = data["sources"].get(key)
        suggestion = None if source else SUGGESTIONS.get(_squash(product["product"]))
        rows.append({**product, "source": source, "suggestion": suggestion, "result": data["results"].get(key)})
    rows.sort(key=lambda r: (0 if (r["result"] or {}).get("status") == "update" else 1 if r["source"] else 2,
                             r["vendor"].lower(), r["product"].lower()))
    nxt = None
    if data.get("enabled"):
        try:
            nxt = next_run(data["cron"], datetime.now()).isoformat(timespec="minutes")
        except ValueError:
            nxt = None
    return {"products": rows, "enabled": data.get("enabled", False), "cron": data.get("cron"), "next_check": nxt,
            "checked_at": data.get("checked_at"),
            "updates": sum(1 for r in rows if (r["result"] or {}).get("status") == "update")}


def is_due(window_start: datetime, now: datetime) -> bool:
    data = load()
    if not data.get("enabled") or not data["sources"]:
        return False
    try:
        return next_run(data["cron"], window_start) <= now
    except ValueError:
        return False


def scheduled_pass() -> dict[str, Any]:
    result = check()
    if result["updates"]:
        try:
            from audiotheca import notify

            notify.send("Plugin updates available", f"{result['updates']} product(s) have a newer version.")
        except Exception:  # noqa: BLE001
            pass
    return result

