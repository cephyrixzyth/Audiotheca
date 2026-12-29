"""Batch editor support for UCS sound-effect names: read what files already say and suggest categories.

* ``read_rows`` fills the editor grid from each file's UCS name and iXML
  ``<USER>`` block (CatID, FX name, creator, source, description, keywords,
  designer, library, microphone, location).
* ``suggest`` proposes a CatID per file from the words in its name, learnt from
  files in the library that are already UCS-named, and from the official UCS
  category list when one has been loaded (its CSV export: CatID, category,
  subcategory, explanation and synonyms columns).
"""

from __future__ import annotations

import csv
import io
import re
import xml.etree.ElementTree as ET  # noqa: S405 - local files, no entity expansion in the stdlib parser
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from audiotheca.local_storage import read_json, write_json
from audiotheca.ucs_writeback import EXTRA_FIELDS, _chunks, fx_name_from

_CATID = re.compile(r"^([A-Z]{2,8}[A-Za-z]{2,12})_(.+)$")
_WORD = re.compile(r"[A-Za-z]{3,}")
_STOP = {"the", "and", "with", "from", "for", "one", "two", "sfx", "wav", "take", "mono", "stereo", "version", "mix"}


def categories_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "ucs_categories.json"


def load_categories() -> list[dict[str, Any]]:
    return list(read_json(categories_path(), {"rows": []}).get("rows") or [])


def import_categories(text: str) -> dict[str, Any]:
    """Load the UCS category list from its CSV export (any column order; headers are matched by name)."""
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")))
    rows = list(reader)
    header_index = next((i for i, r in enumerate(rows[:10]) if any(c.strip().lower() == "catid" for c in r)), None)
    if header_index is None:
        raise ValueError("The CSV needs a CatID column")
    header = [c.strip().lower() for c in rows[header_index]]

    def col(*names: str) -> int | None:
        for name in names:
            if name in header:
                return header.index(name)
        return None

    cat_i, catg_i, sub_i = col("catid"), col("category"), col("subcategory")
    expl_i, syn_i = col("explanations", "explanation"), col("synonyms - comma separated", "synonyms")
    out = []
    for row in rows[header_index + 1:]:
        if cat_i is None or cat_i >= len(row) or not row[cat_i].strip():
            continue

        def cell(index: int | None) -> str:
            return row[index].strip() if index is not None and index < len(row) else ""

        out.append({"cat_id": cell(cat_i), "category": cell(catg_i), "subcategory": cell(sub_i),
                    "explanation": cell(expl_i)[:400],
                    "synonyms": [s.strip().lower() for s in cell(syn_i).split(",") if s.strip()][:40]})
    if not out:
        raise ValueError("No categories found in the CSV")
    write_json(categories_path(), {"rows": out})
    return {"categories": len(out)}


def read_ixml(path: Path) -> dict[str, str]:
    if path.suffix.lower() not in {".wav", ".wave", ".bwf"}:
        return {}
    try:
        _form, chunks = _chunks(path)
    except (OSError, ValueError):
        return {}
    for chunk_id, offset, length in chunks:
        if chunk_id == b"iXML" and length < 4_000_000:
            with path.open("rb") as handle:
                handle.seek(offset)
                raw = handle.read(length).rstrip(b"\x00")
            try:
                root = ET.fromstring(raw)  # noqa: S314
            except ET.ParseError:
                return {}
            user = root.find("USER")
            if user is None:
                user = root.find("UCS")
            if user is None:
                return {}
            return {child.tag.upper(): (child.text or "").strip() for child in user}
    return {}


def read_rows(paths: list[str]) -> list[dict[str, Any]]:
    tag_for = {v: k for k, v in EXTRA_FIELDS.items()}
    rows = []
    for raw in paths:
        path = Path(raw)
        row: dict[str, Any] = {"path": raw, "name": path.name, "cat_id": "", "fx_name": fx_name_from(path.stem),
                               "creator_id": "", "source_id": "", "user_data": "", "from": "name"}
        parts = path.stem.split("_")
        match = _CATID.match(path.stem)
        if match and len(parts) >= 4:
            row.update({"cat_id": parts[0], "fx_name": parts[1], "creator_id": parts[2], "source_id": parts[3],
                        "user_data": "_".join(parts[4:]), "from": "ucs name"})
        ixml = read_ixml(path)
        if ixml:
            for key, tag in (("cat_id", "CATID"), ("fx_name", "FXNAME"), ("creator_id", "CREATORID"),
                             ("source_id", "SOURCEID"), ("user_data", "USERDATA")):
                if ixml.get(tag):
                    row[key] = ixml[tag]
            for tag, value in ixml.items():
                if tag in tag_for and value:
                    row[tag_for[tag]] = value
            row["from"] = "ixml"
        rows.append(row)
    return rows


def _words(text: str) -> set[str]:
    return {w.lower() for w in _WORD.findall(text.replace("_", " ")) if w.lower() not in _STOP}


def learn(root: Path, *, max_files: int = 50000) -> dict[str, Counter[str]]:
    """Word -> CatID counts from files already named the UCS way under ``root``."""
    table: dict[str, Counter[str]] = defaultdict(Counter)
    seen = 0
    for item in root.rglob("*"):
        if seen >= max_files:
            break
        if not item.is_file() or item.suffix.lower() not in {".wav", ".flac", ".aif", ".aiff", ".mp3", ".ogg"}:
            continue
        seen += 1
        parts = item.stem.split("_")
        if len(parts) >= 4 and _CATID.match(item.stem):
            for word in _words(parts[1]):
                table[word][parts[0]] += 1
    return table


def suggest(paths: list[str], root: Path | None = None, *, limit: int = 3) -> dict[str, list[dict[str, Any]]]:
    learnt = learn(root) if root else {}
    official = load_categories()
    by_word: dict[str, Counter[str]] = defaultdict(Counter)
    for cat in official:
        words = _words(f"{cat['category']} {cat['subcategory']}") | set(cat.get("synonyms") or [])
        for word in words:
            by_word[word][cat["cat_id"]] += 3 if word in _words(cat["subcategory"]) else 1
    out: dict[str, list[dict[str, Any]]] = {}
    for raw in paths:
        words = _words(Path(raw).stem) | _words(Path(raw).parent.name)
        score: Counter[str] = Counter()
        for word in words:
            for cat_id, n in (learnt.get(word) or {}).items():
                score[cat_id] += 2 * n
            for cat_id, n in by_word.get(word, {}).items():
                score[cat_id] += n
        labels = {c["cat_id"]: f"{c['category']} / {c['subcategory']}" for c in official}
        out[raw] = [{"cat_id": cat_id, "score": n, "label": labels.get(cat_id, "")}
                    for cat_id, n in score.most_common(limit)]
    return out
