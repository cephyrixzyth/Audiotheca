"""Import pipeline — identify new downloads in an Incoming folder and file them.

For every top-level file or folder in the Incoming folder the pipeline:

  1. identifies the vendor (PE CompanyName for installers, then vendor keywords),
  2. compares it with the latest scan run: ``duplicate`` (same product and
     version already in the library), ``newer_version`` or ``older_version``
     of something you have, or ``new``,
  3. proposes a destination using the active naming template.

You then choose **apply** (move to the proposed destination), **as-is** (move
into the bin without a vendor folder) or **skip**. Every move goes through the
transaction ledger, so it can be undone from the audit log. With an
auto-apply threshold set, confident ``new`` and ``newer_version`` items are
filed automatically; duplicates are never auto-applied.

Partial downloads (``.part``, ``.crdownload``, ``.!qB``, ``.tmp``) and items
modified in the last two minutes are left alone.
"""

from __future__ import annotations

import hashlib
import os
import stat
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from api.paths import report_dir
from audiotheca.file_integrity import content_identity
from audiotheca.local_storage import locked, read_json, write_json

CONFIG_PATH = report_dir() / "import_pipeline.json"
PARTIAL_SUFFIXES = (".part", ".crdownload", ".!qb", ".tmp", ".download", ".partial", ".aria2")
SETTLE_SECONDS = 120
ACTIONS = ("apply", "as_is", "skip")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _default() -> dict[str, Any]:
    return {"version": 1, "incoming": "", "library_root": "", "default_bin": "", "auto_apply_threshold": None,
            "decisions": {}, "last_auto": None}


def load_config() -> dict[str, Any]:
    return read_json(CONFIG_PATH, _default())


def public_config() -> dict[str, Any]:
    config = load_config()
    return ({k: v for k, v in config.items() if k != "decisions"}
            | {"decided": len(config["decisions"]), "auto_interval_s": auto_interval_s()})


def auto_interval_s() -> int:
    """How often the server files confident items on its own (0 turns the background pass off)."""
    try:
        return max(0, int(float(os.environ.get("AUDIOTHECA_IMPORT_AUTO_INTERVAL_S", "300"))))
    except ValueError:
        return 300


def save_settings(*, incoming: str | None = None, library_root: str | None = None, default_bin: str | None = None,
                  auto_apply_threshold: float | None | str = "unset") -> dict[str, Any]:
    with locked(CONFIG_PATH.with_suffix(".lock")):
        config = load_config()
        if incoming is not None:
            config["incoming"] = incoming.strip()
        if library_root is not None:
            config["library_root"] = library_root.strip()
        if default_bin is not None:
            clean = default_bin.strip().strip("/\\")
            if any(part in {"..", "."} for part in clean.replace("\\", "/").split("/")):
                raise ValueError("default_bin must be a folder name inside the library")
            config["default_bin"] = clean
        if auto_apply_threshold != "unset":
            if auto_apply_threshold is None:
                config["auto_apply_threshold"] = None
            else:
                value = float(auto_apply_threshold)
                if not 0.5 <= value <= 1.0:
                    raise ValueError("auto_apply_threshold must be between 0.5 and 1.0")
                config["auto_apply_threshold"] = value
        write_json(CONFIG_PATH, config)
    return public_config()


# ── Identification ───────────────────────────────────────────────────────────


def _vendor_keywords() -> list[tuple[str, str]]:
    from audiotheca.vendor_overrides import load_user_vendors
    from audiotheca.vendor_db import VENDOR_DATABASE

    pairs: list[tuple[str, str]] = []
    for group in VENDOR_DATABASE.values():
        for vendor, keywords in group.items():
            pairs.append((vendor, vendor.lower()))
            pairs += [(vendor, kw) for kw in keywords]
    from audiotheca.extensions import vendor_rows

    for row in [*load_user_vendors(), *vendor_rows()]:
        pairs.append((row.company, row.company.lower()))
        pairs += [(row.company, kw) for kw in row.keywords]
    return pairs


def identify_name(name: str, path: Path | None = None) -> dict[str, Any]:
    from audiotheca.plugin_ledger import read_pe_version_info, squash
    from audiotheca.vendor_overrides import match_keyword

    pairs = _vendor_keywords()
    if path is not None and path.is_file() and path.suffix.lower() in {".exe", ".msi", ".dll"}:
        company = read_pe_version_info(path).get("CompanyName", "")
        if company:
            cs = squash(company)
            for vendor, _kw in pairs:
                vs = squash(vendor)
                if len(vs) >= 3 and (vs in cs or cs in vs):
                    return {"vendor": vendor, "confidence": 0.95, "method": "pe_company"}
            return {"vendor": company.strip(), "confidence": 0.75, "method": "pe_company_unlisted"}
    best: tuple[int, str, str] | None = None
    sample = name.replace("_", " ").replace(".", " ")
    for vendor, keyword in pairs:
        if len(keyword) < 3:
            continue
        if match_keyword(keyword, sample).get("matches"):
            score = len(keyword)
            if best is None or score > best[0]:
                best = (score, vendor, keyword)
    if best:
        _score, vendor, keyword = best
        confidence = 0.92 if squash(keyword) == squash(vendor) else 0.85
        return {"vendor": vendor, "confidence": confidence, "method": f"keyword:{keyword}"}
    return {"vendor": "", "confidence": 0.0, "method": "unknown"}


# ── Incoming listing ─────────────────────────────────────────────────────────


def _resolve_incoming(config: dict[str, Any]) -> Path | None:
    raw = (config.get("incoming") or "").strip()
    return Path(raw) if raw else None


def _inspect(path: Path, now: float) -> tuple[str, float]:
    """Check the entire tree. Return a listing revision and size, or a reason to wait."""
    digest = hashlib.sha256()
    total = 0

    def visit(item: Path) -> None:
        nonlocal total
        info = item.lstat()
        if item.name.lower().endswith(PARTIAL_SUFFIXES):
            raise ValueError(f"Unfinished download: {item.name}")
        if now - info.st_mtime < SETTLE_SECONDS:
            raise ValueError(f"Recently changed: {item.name}")
        digest.update(repr((str(item), info.st_dev, info.st_ino, info.st_mtime_ns,
                            info.st_ctime_ns, info.st_size)).encode("utf-8", "surrogatepass"))
        if stat.S_ISDIR(info.st_mode) and not getattr(item, "is_junction", lambda: False)():
            for child in sorted(item.iterdir(), key=lambda p: p.name):
                visit(child)
        elif stat.S_ISREG(info.st_mode):
            with item.open("rb"):
                total += info.st_size
        else:
            raise ValueError(f"Link or special file: {item.name}")

    visit(path)
    return digest.hexdigest(), round(total / (1024 * 1024), 2)


class ScanIndex:
    """Read the latest report and group its rows once for the whole batch."""

    def __init__(self):
        from audiotheca.plugin_ledger import product_key, squash
        from audiotheca.run_items import latest_stamp, load_items

        self.stamp = latest_stamp()
        self.products: dict[tuple[str, str], list[dict]] = {}
        self.bins: dict[str, dict[str, int]] = {}
        for item in load_items(self.stamp) if self.stamp else []:
            vendor = item.get("vendor", "")
            key = squash(vendor)
            product = product_key(item.get("item_name", ""), vendor)
            self.products.setdefault((key, product), []).append(item)
            section = item.get("section")
            if section:
                counts = self.bins.setdefault(key, {})
                counts[section] = counts.get(section, 0) + 1

    def vendor_bin(self, vendor: str) -> str:
        from audiotheca.plugin_ledger import squash

        counts = self.bins.get(squash(vendor), {})
        return max(counts, key=counts.__getitem__, default="")


def _compare_with_library(name: str, vendor: str, index: ScanIndex) -> dict[str, Any]:
    from audiotheca.plugin_ledger import parse_version, product_key, squash, version_str

    product = product_key(name, vendor)
    version = parse_version(name)
    vsq = squash(vendor)
    best: dict[str, Any] | None = None
    # A row without an identified vendor may still include it in the product name.
    candidates = [*index.products.get((vsq, product), []), *index.products.get(("", product), []),
                  *index.products.get(("", vsq + product), [])]
    for item in candidates:
        other = product_key(item.get("item_name", ""), item.get("vendor", "") or vendor)
        if len(product) < 4 or other != product:
            continue
        other_version = parse_version(item.get("version_key", "")) or parse_version(item.get("item_name", ""))
        candidate = {"item_name": item.get("item_name"), "path": item.get("path"), "section": item.get("section", ""),
                     "version": version_str(other_version), "_v": other_version or ()}
        if best is None or candidate["_v"] > best["_v"]:
            best = candidate
    if best is None:
        return {"library_status": "new", "match": None}
    if version and best["_v"]:
        if version > best["_v"]:
            status = "newer_version"
        elif version < best["_v"]:
            status = "older_version"
        else:
            status = "duplicate"
    else:
        status = "duplicate"
    best.pop("_v")
    return {"library_status": status, "match": best}


def propose(path: Path, index: ScanIndex, config: dict[str, Any]) -> dict[str, Any]:
    from audiotheca.naming_template import DEFAULT_TEMPLATE, active_template, fields_for, render

    ident = identify_name(path.name, path)
    compare = _compare_with_library(path.name, ident["vendor"], index) if ident["vendor"] else \
        {"library_status": "unidentified", "match": None}
    bin_name = (compare.get("match") or {}).get("section") or index.vendor_bin(ident["vendor"]) or \
        config.get("default_bin", "")
    destination = ""
    as_is = "/".join(p for p in (bin_name, path.name) if p)
    if ident["vendor"]:
        fields = fields_for(name=path.name, vendor=ident["vendor"], bin_name=bin_name)
        destination = render(active_template() or DEFAULT_TEMPLATE, fields)
    return {
        "name": path.name,
        "path": str(path),
        "is_dir": path.is_dir(),
        **ident,
        **compare,
        "bin": bin_name,
        "destination": destination,
        "as_is_destination": as_is,
        "recommended": "skip" if compare["library_status"] in {"duplicate", "older_version"} else
        ("apply" if destination else "as_is"),
    }


def list_incoming(*, now: float | None = None, index: ScanIndex | None = None) -> dict[str, Any]:
    from audiotheca.transaction_ledger import review_moves

    config = load_config()
    incoming = _resolve_incoming(config)
    if incoming is None:
        return {"configured": False, "items": [], "waiting": []}
    if not incoming.is_dir():
        return {"configured": True, "incoming": str(incoming), "error": "Incoming folder not found", "items": [],
                "waiting": []}
    index = index or ScanIndex()
    latest_moves = {row["src"]: row for row in review_moves("import")}
    now = time.time() if now is None else now
    proposals: list[dict[str, Any]] = []
    waiting: dict[str, str] = {}
    for entry in sorted(incoming.iterdir(), key=lambda p: p.name.lower()):
        lower = entry.name.lower()
        if lower.startswith(".") or lower in {"thumbs.db", "desktop.ini"}:
            continue
        decision = config["decisions"].get(str(entry), {})
        move = latest_moves.get(str(entry), {})
        undone = move.get("status") in {"reversed", "reversing"}
        skipped = decision.get("action") == "skip"
        try:
            revision, size_mb = _inspect(entry, now)
            identity = content_identity(entry) if skipped or undone else None
            if skipped and identity == decision.get("identity"):
                continue
        except (OSError, ValueError) as exc:
            waiting[entry.name] = str(exc)
            continue
        proposals.append({**propose(entry, index, config), "size_mb": size_mb, "revision": revision,
                          "restored": undone and identity == move.get("identity")})
    return {"configured": True, "incoming": str(incoming), "stamp": index.stamp, "items": proposals,
            "waiting": list(waiting), "waiting_reasons": waiting,
            "auto_apply_threshold": config.get("auto_apply_threshold")}


# ── Applying ─────────────────────────────────────────────────────────────────


def _record(path: str, action: str, **extra: Any) -> None:
    with locked(CONFIG_PATH.with_suffix(".lock")):
        config = load_config()
        config["decisions"][path] = {"action": action, "at": _now_iso(), **extra}
        # Keep the decision log bounded.
        if len(config["decisions"]) > 5000:
            for key in sorted(config["decisions"], key=lambda k: config["decisions"][k]["at"])[:1000]:
                config["decisions"].pop(key, None)
        write_json(CONFIG_PATH, config)


def apply(path: str, action: str, *, library_root: Path, dry_run: bool = True, destination: str | None = None,
          batch_id: str | None = None, index: ScanIndex | None = None,
          revision: str | None = None) -> dict[str, Any]:
    """Run one decision. ``library_root`` must already be validated by the caller."""
    from api import security
    from audiotheca import transaction_ledger as ledger

    if action not in ACTIONS:
        raise ValueError(f"action must be one of {', '.join(ACTIONS)}")
    config = load_config()
    incoming = _resolve_incoming(config)
    src = Path(path)
    if incoming is None or src.parent != incoming:
        raise ValueError("Item is not in the configured Incoming folder")
    if not os.path.lexists(src):
        raise FileNotFoundError(f"{src.name} is no longer in the Incoming folder")
    current, _ = _inspect(src, time.time())
    if revision is not None and revision != current:
        raise ValueError("Incoming item changed — refresh and review again")

    def recheck() -> None:
        if _inspect(src, time.time())[0] != current:
            raise ValueError("Incoming item changed during verification — review again")

    if action == "skip":
        if not dry_run:
            identity = content_identity(src)
            recheck()
            _record(str(src), "skip", identity=identity)
        return {"ok": True, "action": "skip", "path": str(src), "dry_run": dry_run}
    relative = destination
    if not relative:
        proposal = propose(src, index or ScanIndex(), config)
        relative = proposal["destination"] if action == "apply" else proposal["as_is_destination"]
    if not relative:
        raise ValueError("No destination: the vendor is unknown. Use as-is or set a destination")
    relative = security._sanitize_relative_dest(relative, library_root)
    dst = library_root.joinpath(*relative.replace("\\", "/").split("/"))
    if not security.is_path_under(dst, library_root):
        raise ValueError("Destination escapes the library root")
    if os.path.lexists(dst):
        raise FileExistsError(f"Destination already exists: {relative}")
    if dry_run:
        return {"ok": True, "action": action, "path": str(src), "destination": str(dst), "dry_run": True}
    batch = batch_id or ledger.new_batch_id()
    ok, error = ledger.guarded_move(src, dst, batch_id=batch, op="import", pre_move=recheck,
                                    meta={"source": "import_pipeline", "action": action})
    if not ok:
        raise OSError(error or "Move failed")
    _record(str(src), action, destination=str(dst), batch_id=batch)
    return {"ok": True, "action": action, "path": str(src), "destination": str(dst), "batch_id": batch,
            "dry_run": False}


def auto_apply(*, library_root: Path) -> dict[str, Any]:
    """File confident new items automatically. Never touches duplicates or older versions."""
    config = load_config()
    threshold = config.get("auto_apply_threshold")
    if threshold is None:
        return {"applied": 0, "skipped": "auto-apply is off"}
    index = ScanIndex()
    listing = list_incoming(index=index)
    from audiotheca.transaction_ledger import new_batch_id

    batch = new_batch_id()
    applied: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for item in listing.get("items", []):
        if item["confidence"] < float(threshold) or item["library_status"] not in {"new", "newer_version"}:
            continue
        if item["restored"] or not item["destination"]:
            continue
        try:
            applied.append(apply(item["path"], "apply", library_root=library_root, dry_run=False,
                                 index=index, destination=item["destination"], revision=item["revision"],
                                 batch_id=batch))
        except (OSError, ValueError) as exc:
            errors.append({"path": item["path"], "error": str(exc)})
    result = {"applied": len(applied), "results": applied, "errors": errors,
              "waiting_reasons": listing.get("waiting_reasons", {})}
    record_auto_run(result)
    return result


def record_auto_run(result: dict[str, Any], *, trigger: str = "") -> None:
    """Keep a short summary of the latest auto-apply pass for the Import view."""
    summary = {
        "at": _now_iso(),
        "applied": int(result.get("applied") or 0),
        "failed": len(result.get("errors") or []),
        "first_error": ((result.get("errors") or [{}])[0].get("error") or "")[:300],
        "skipped": str(result.get("skipped") or "")[:300],
        "items": [Path(r["path"]).name for r in (result.get("results") or [])][:20],
    }
    if trigger:
        summary["trigger"] = trigger
    with locked(CONFIG_PATH.with_suffix(".lock")):
        config = load_config()
        config["last_auto"] = summary
        write_json(CONFIG_PATH, config)
