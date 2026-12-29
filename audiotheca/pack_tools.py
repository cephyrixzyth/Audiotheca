"""Sample packs: where each one came from, what its licence allows, and whether any project uses it.

**Licences.** Each pack (a folder) gets a record: vendor, store, order number,
purchase date, price, licence type, attribution text, restrictions and notes.
Licence and readme files inside the pack are read to suggest the licence
(royalty-free, Creative Commons variants, non-commercial, attribution, demo or
evaluation, no resale of samples). Single files can override their pack.
Reports list packs with no licence on record, non-commercial or
attribution-required packs, and the credits a project needs.

**Usage.** With DAW projects indexed, each pack shows how many projects use
its files (by full path, or by file name when a project was made on another
machine), when it was last used, and its size, so packs never used in any
project stand out. Unused packs can be moved to a holding folder, with undo.
"""

from __future__ import annotations

import csv
import io
import json
import os
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from audiotheca import tag_io

LICENCES = {
    "royalty_free": "Royalty-free (commercial use allowed)",
    "cc0": "CC0 / public domain",
    "cc_by": "CC BY (credit required)",
    "cc_by_sa": "CC BY-SA (credit, share alike)",
    "cc_by_nc": "CC BY-NC (no commercial use)",
    "cc_by_nd": "CC BY-ND (no changes)",
    "personal": "Personal or non-commercial use only",
    "demo": "Demo or evaluation only",
    "custom": "Custom licence (see notes)",
    "unknown": "Unknown",
}
COMMERCIAL_OK = {"royalty_free", "cc0", "cc_by", "cc_by_sa", "cc_by_nd"}
NEEDS_CREDIT = {"cc_by", "cc_by_sa", "cc_by_nc", "cc_by_nd"}
FIELDS = ("name", "vendor", "store", "store_url", "order_ref", "purchased", "price", "licence", "attribution",
          "restrictions", "notes", "licence_file")
LICENCE_FILE = re.compile(r"(?i)(licen[cs]e|eula|terms|readme|read me|copyright|attribution|credits)[^/\\]*\.(txt|md|pdf|rtf|html?)$")
AUDIO_EXTS = {".wav", ".aif", ".aiff", ".flac", ".mp3", ".ogg", ".rex", ".rx2", ".mid", ".midi", ".m4a"}
TRASH_BATCHES = "unused_pack_batches"
_lock = threading.Lock()

_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("cc0", re.compile(r"(?i)\bCC0\b|creative commons zero|public domain dedication|public domain")),
    ("cc_by_nc", re.compile(r"(?i)\bCC[- ]BY[- ]NC\b|attribution[- ]noncommercial|non-?commercial")),
    ("cc_by_nd", re.compile(r"(?i)\bCC[- ]BY[- ]ND\b|noderivatives|no derivatives")),
    ("cc_by_sa", re.compile(r"(?i)\bCC[- ]BY[- ]SA\b|sharealike|share alike")),
    ("cc_by", re.compile(r"(?i)\bCC[- ]BY\b|creative commons attribution")),
    ("demo", re.compile(r"(?i)\b(demo|evaluation|trial) (version|only|use)\b|for evaluation purposes")),
    ("personal", re.compile(r"(?i)personal use only|not for commercial|for personal use")),
    ("royalty_free", re.compile(r"(?i)royalty[- ]free|100% royalty|cleared for commercial|commercial (use|release)s? "
                                r"(is |are )?(allowed|permitted)|use (them |these )?in (your )?commercial")),
]
_RESTRICTIONS = [
    (re.compile(r"(?i)(may|must) not (be )?(re-?sell|re-?distribut|resold|sold|share)|no (re-?sale|redistribution)"),
     "No resale or sharing of the samples themselves"),
    (re.compile(r"(?i)sample (pack|library) (creation|production)|competing (product|sample)"),
     "Not for making other sample packs"),
    (re.compile(r"(?i)content ?id|youtube content id"), "No Content ID registration"),
    (re.compile(r"(?i)(credit|attribut)\w* (is |must be |required)"), "Credit required"),
    (re.compile(r"(?i)(ai|machine learning|train)\w* (training|models?)"), "No AI training"),
]
_STORES = [
    ("Splice", re.compile(r"(?i)splice")), ("Loopmasters", re.compile(r"(?i)loopmasters")),
    ("Native Instruments", re.compile(r"(?i)native instruments|\bNI\b")), ("Sounds.com", re.compile(r"(?i)sounds\.com")),
    ("Loopcloud", re.compile(r"(?i)loopcloud")), ("ADSR Sounds", re.compile(r"(?i)adsr ?sounds")),
    ("Freesound", re.compile(r"(?i)freesound")), ("Bandcamp", re.compile(r"(?i)bandcamp")),
    ("Producer Loops", re.compile(r"(?i)producer ?loops")), ("Plugin Boutique", re.compile(r"(?i)plugin ?boutique")),
]
_FREESOUND_NAME = re.compile(r"^\d{2,9}__[^_]+__")


def db_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "sample_packs.sqlite3"


def _db() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("CREATE TABLE IF NOT EXISTS packs (folder TEXT PRIMARY KEY, data TEXT, detected TEXT, updated REAL)")
    con.execute("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, data TEXT, updated REAL)")
    return con


def _read_text(path: Path, limit: int = 200_000) -> str:
    if path.suffix.lower() == ".pdf":
        raw = path.read_bytes()[:limit * 4]
        # Good enough for licence keywords: text runs in uncompressed PDFs.
        return " ".join(re.findall(rb"\(([^()]{3,200})\)", raw)[:4000]).decode("latin-1", "replace") if raw else ""
    text = path.read_bytes()[:limit].decode("utf-8", "replace")
    if path.suffix.lower() in {".html", ".htm", ".rtf"}:
        text = re.sub(r"<[^>]+>|\\[a-z]+\d* ?|[{}]", " ", text)
    return text


def detect(folder: Path, *, max_files: int = 20) -> dict[str, Any]:
    """Suggest a licence and store from the licence and readme files in a pack."""
    docs: list[Path] = []
    for depth, pattern in ((0, "*"), (1, "*/*")):
        for item in sorted(folder.glob(pattern)):
            if item.is_file() and LICENCE_FILE.search(item.name):
                docs.append(item)
        if docs or depth:
            break
    docs = docs[:max_files]
    found: dict[str, Any] = {"files": [str(d) for d in docs], "licence": "unknown", "restrictions": [], "store": "",
                             "evidence": ""}
    text = ""
    for doc in docs:
        try:
            text += "\n" + _read_text(doc)
        except OSError:
            continue
    names = [p.name for p in folder.iterdir()] if folder.is_dir() else []
    for code, rule in _RULES:
        match = rule.search(text)
        if match:
            found["licence"] = code
            start = max(0, match.start() - 80)
            found["evidence"] = re.sub(r"\s+", " ", text[start:match.end() + 80]).strip()
            break
    found["restrictions"] = [label for rule, label in _RESTRICTIONS if rule.search(text)]
    for store, rule in _STORES:
        if rule.search(text) or rule.search(folder.name):
            found["store"] = store
            break
    freesound = [n for n in names if _FREESOUND_NAME.match(n)]
    if freesound and not found["store"]:
        found["store"] = "Freesound"
        found["note"] = "Freesound downloads carry their own licence each; check every sound's page"
    url = re.search(r"https?://[^\s\"'<>)]+", text)
    if url:
        found["url"] = url.group(0).rstrip(".,")
    return found


def packs_under(root: Path, depth: int = 1) -> list[Path]:
    level = [root]
    for _ in range(max(1, min(depth, 4))):
        level = [c for f in level for c in sorted(f.iterdir()) if c.is_dir() and not c.name.startswith((".", "@", "#"))]
    return level


def _summary(folder: Path) -> dict[str, Any]:
    count, size, newest = 0, 0, 0.0
    for dirpath, _dirs, filenames in os.walk(folder):
        for name in filenames:
            if Path(name).suffix.lower() in AUDIO_EXTS:
                try:
                    st = os.stat(os.path.join(dirpath, name))
                except OSError:
                    continue
                count += 1
                size += st.st_size
                newest = max(newest, st.st_mtime)
    return {"files": count, "bytes": size, "newest": newest}


def record(folder: Path) -> dict[str, Any] | None:
    with _lock, _db() as con:
        row = con.execute("SELECT data, detected, updated FROM packs WHERE folder=?", (str(folder),)).fetchone()
    if not row:
        return None
    return {**json.loads(row["data"] or "{}"), "detected": json.loads(row["detected"] or "null"), "updated": row["updated"]}


def save(folder: Path, payload: dict[str, Any]) -> dict[str, Any]:
    data = {k: str(payload.get(k) or "").strip()[:4000] for k in FIELDS if k in payload}
    if data.get("licence") and data["licence"] not in LICENCES:
        raise ValueError(f"licence must be one of {', '.join(LICENCES)}")
    with _lock, _db() as con:
        row = con.execute("SELECT data FROM packs WHERE folder=?", (str(folder),)).fetchone()
        merged = {**(json.loads(row["data"]) if row and row["data"] else {}), **data}
        con.execute("INSERT INTO packs (folder, data, updated) VALUES (?,?,?) ON CONFLICT(folder) DO UPDATE SET "
                    "data=excluded.data, updated=excluded.updated", (str(folder), json.dumps(merged), time.time()))
    return record(folder) or {}


def save_detected(folder: Path, found: dict[str, Any]) -> None:
    with _lock, _db() as con:
        con.execute("INSERT INTO packs (folder, data, detected, updated) VALUES (?, '{}', ?, ?) ON CONFLICT(folder) "
                    "DO UPDATE SET detected=excluded.detected", (str(folder), json.dumps(found), time.time()))


def save_file(path: Path, payload: dict[str, Any]) -> dict[str, Any]:
    data = {k: str(payload.get(k) or "").strip()[:2000] for k in ("licence", "attribution", "source", "notes")
            if k in payload}
    if data.get("licence") and data["licence"] not in LICENCES:
        raise ValueError("Unknown licence")
    with _lock, _db() as con:
        if not any(data.values()):
            con.execute("DELETE FROM files WHERE path=?", (str(path),))
        else:
            con.execute("INSERT OR REPLACE INTO files VALUES (?,?,?)", (str(path), json.dumps(data), time.time()))
    return data


def licence_for(path: Path) -> dict[str, Any]:
    """The licence that applies to one file: its own override, else the nearest pack above it."""
    with _lock, _db() as con:
        own = con.execute("SELECT data FROM files WHERE path=?", (str(path),)).fetchone()
        if own:
            return {**json.loads(own["data"]), "from": "file"}
        folder = path.parent
        for _ in range(8):
            row = con.execute("SELECT folder, data, detected FROM packs WHERE folder=?", (str(folder),)).fetchone()
            if row:
                data = json.loads(row["data"] or "{}")
                detected = json.loads(row["detected"] or "null") or {}
                licence = data.get("licence") or detected.get("licence") or "unknown"
                return {**data, "licence": licence, "pack": row["folder"],
                        "from": "pack" if data.get("licence") else "detected"}
            if folder.parent == folder:
                break
            folder = folder.parent
    return {"licence": "unknown", "from": None}


# --------------------------------------------------------------------------- usage in projects


def _usage_index() -> dict[str, Any]:
    from audiotheca import daw_projects

    data = daw_projects._load()  # noqa: SLF001 - read-only view of the project index
    by_path: dict[str, set[int]] = {}
    by_name: dict[str, set[int]] = {}
    for index, project in enumerate(data["projects"]):
        for sample in project.get("samples", []):
            norm = daw_projects._resolved_sample(project["path"], sample)  # noqa: SLF001
            if norm:
                by_path.setdefault(norm, set()).add(index)
                by_name.setdefault(norm.rsplit("/", 1)[-1], set()).add(index)
    return {"projects": data["projects"], "indexed_at": data.get("indexed_at"), "by_path": by_path, "by_name": by_name}


def pack_usage(folder: Path, index: dict[str, Any]) -> dict[str, Any]:
    exact: set[int] = set()
    named: set[int] = set()
    used_files = 0
    for dirpath, _dirs, filenames in os.walk(folder):
        for name in filenames:
            if Path(name).suffix.lower() not in AUDIO_EXTS:
                continue
            norm = os.path.join(dirpath, name).replace("\\", "/").lower()
            hit = index["by_path"].get(norm) or set()
            by_name = index["by_name"].get(name.lower(), set()) if len(name) >= 8 else set()
            exact |= hit
            named |= by_name
            used_files += bool(hit or by_name)
    projects = [index["projects"][i] for i in sorted(exact | named)]
    last = max((p.get("modified") or "" for p in projects), default="")
    return {"projects": len(projects), "by_path": len(exact), "by_name_only": len(named - exact),
            "used_files": used_files, "last_used": last,
            "names": sorted({p["name"] for p in projects}, key=str.lower)[:8]}


def overview(root: Path, *, depth: int = 1, usage: bool = True, detect_missing: bool = True) -> dict[str, Any]:
    index = _usage_index() if usage else None
    rows = []
    for folder in packs_under(root, depth):
        saved = record(folder) or {}
        detected = saved.get("detected")
        if detected is None and detect_missing:
            detected = detect(folder)
            save_detected(folder, detected)
        licence = saved.get("licence") or (detected or {}).get("licence") or "unknown"
        row = {"folder": str(folder), "name": saved.get("name") or folder.name, **_summary(folder),
               "licence": licence, "licence_source": "saved" if saved.get("licence") else "detected"
               if licence != "unknown" else None, "store": saved.get("store") or (detected or {}).get("store", ""),
               "vendor": saved.get("vendor", ""), "attribution": saved.get("attribution", ""),
               "restrictions": saved.get("restrictions") or "; ".join((detected or {}).get("restrictions") or []),
               "order_ref": saved.get("order_ref", ""), "purchased": saved.get("purchased", ""),
               "price": saved.get("price", ""), "notes": saved.get("notes", ""),
               "licence_files": (detected or {}).get("files", []), "evidence": (detected or {}).get("evidence", ""),
               "detected_note": (detected or {}).get("note", "")}
        if index is not None:
            row["usage"] = pack_usage(folder, index)
        rows.append(row)
    flags = {
        "unknown_licence": sum(1 for r in rows if r["licence"] == "unknown"),
        "no_commercial_use": sum(1 for r in rows if r["licence"] in {"cc_by_nc", "personal", "demo"}),
        "credit_required": sum(1 for r in rows if r["licence"] in NEEDS_CREDIT),
        "unused": sum(1 for r in rows if index is not None and r["usage"]["projects"] == 0),
    }
    return {"root": str(root), "packs": rows, "flags": flags, "licences": LICENCES,
            "projects_indexed": index is not None and bool(index["indexed_at"]),
            "project_count": len(index["projects"]) if index else 0}


def credits_for_project(project_path: str) -> dict[str, Any]:
    """Licences of every sample a project uses, and the credit lines it needs."""
    from audiotheca import daw_projects

    data = daw_projects._load()  # noqa: SLF001
    project = next((p for p in data["projects"] if p["path"] == project_path), None)
    if project is None:
        raise ValueError("That project is not in the project index")
    rows, credits, problems = [], [], []
    for sample in project.get("samples", []):
        path = Path(sample)
        info = licence_for(path) if path.is_absolute() else {"licence": "unknown", "from": None}
        rows.append({"sample": sample, **info})
        if info["licence"] in NEEDS_CREDIT:
            credits.append(info.get("attribution") or f"{path.name} ({LICENCES[info['licence']]})")
        if info["licence"] not in COMMERCIAL_OK:
            problems.append({"sample": sample, "licence": info["licence"]})
    return {"project": project["name"], "samples": rows, "credits": sorted(set(credits)), "problems": problems}


def export(root: Path, *, depth: int = 1) -> str:
    data = overview(root, depth=depth, detect_missing=True)
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["Pack", "Folder", "Files", "Size (MB)", "Licence", "Store", "Vendor", "Order", "Purchased", "Price",
                     "Attribution", "Restrictions", "Projects using it", "Last used", "Notes"])
    for r in data["packs"]:
        usage = r.get("usage") or {}
        writer.writerow([r["name"], r["folder"], r["files"], round(r["bytes"] / 1e6, 1), LICENCES[r["licence"]],
                         r["store"], r["vendor"], r["order_ref"], r["purchased"], r["price"], r["attribution"],
                         r["restrictions"], usage.get("projects", ""), usage.get("last_used", ""), r["notes"]])
    return out.getvalue()


def move_unused(folders: list[Path], holding: Path) -> dict[str, Any]:
    """Move packs to a holding folder (for example ``_Unused``). Undo moves them back."""
    index = _usage_index()
    moved, skipped = [], []
    holding.mkdir(parents=True, exist_ok=True)
    for folder in folders:
        if pack_usage(folder, index)["projects"]:
            skipped.append({"path": str(folder), "error": "A project uses this pack"})
            continue
        target = holding / folder.name
        if target.exists():
            skipped.append({"path": str(folder), "error": "The holding folder has one with that name"})
            continue
        try:
            os.replace(folder, target)
        except OSError:
            import shutil

            try:
                shutil.move(str(folder), str(target))
            except OSError as exc:
                skipped.append({"path": str(folder), "error": str(exc)})
                continue
        moved.append({"path": str(folder), "moves": [{"from": str(folder), "to": str(target)}]})
    batch = tag_io.record_batch(TRASH_BATCHES, "unused_packs", moved, {"label": str(holding)}) if moved else None
    return {"batch": batch, "moved": len(moved), "skipped": skipped}


def undo_move(batch: str) -> dict[str, Any]:
    import shutil

    path, data = tag_io.load_batch(TRASH_BATCHES, batch)
    restored, conflicts = 0, []
    for row in data.get("files") or []:
        move = row["moves"][0]
        a, b = Path(move["from"]), Path(move["to"])
        if not b.exists() or a.exists():
            conflicts.append({"path": str(b), "error": "Moved since, or its old place is taken"})
            continue
        shutil.move(str(b), str(a))
        restored += 1
    tag_io.mark_undone(path, data)
    return {"restored": restored, "conflicts": conflicts}
