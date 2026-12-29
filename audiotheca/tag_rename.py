"""Rename and file audio by its tags, with a preview and undo.

A template is a relative path made of fields in braces; text in square brackets
is dropped when a field inside it is empty (the same rules as restructure
templates)::

    {albumartist}/{album}[ ({year})]/[{disc}-]{track} {title}
    {name}[ {bpm}bpm][ {key}]             stamp tempo and key into sample names
    {kind}/{name}                          sort loops and one-shots apart

The last segment is the file name; the extension is kept. Templates are
applied either in place (relative to each file's folder) or under a chosen
destination folder. Files that would collide, or land on a file that exists,
are skipped and listed. Sidecars with the same name (.cue, .lrc, .asd,
.reapeaks, .txt) move with their audio file.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from audiotheca import naming_template, tag_io

FIELDS = ("artist", "albumartist", "album", "title", "track", "disc", "year", "genre", "label", "catno", "composer",
          "bpm", "key", "camelot", "kind", "name", "folder", "ext", "counter")
ANALYSIS_FIELDS = {"bpm", "key", "camelot", "kind"}
PRESETS = [
    {"label": "Artist / Album (Year) / 01 Title", "template": "{albumartist}/{album}[ ({year})]/[{disc}-]{track} {title}"},
    {"label": "01 Title (rename in place)", "template": "[{disc}-]{track} {title}"},
    {"label": "Artist - Title", "template": "{artist} - {title}"},
    {"label": "Genre / Artist / Album", "template": "{genre}/{albumartist}/{album}/{track} {title}"},
    {"label": "Stamp tempo and key into sample names", "template": "{name}[ {bpm}bpm][ {key}]"},
    {"label": "Loops and one-shots in their own folders", "template": "{kind}/{name}"},
    {"label": "Loops by tempo", "template": "{kind}/[{bpm} BPM/]{name}"},
]
SIDECARS = (".cue", ".lrc", ".asd", ".reapeaks", ".txt", ".nfo", ".json")
BATCH_FOLDER = "rename_batches"
_STAMP = re.compile(r"(?i)(?:[ _-]*\b\d{2,3}\s*bpm\b|[ _-]+\b[A-G](?:#|b)?(?:m|min|maj|minor|major)?\b(?=$))")
_FIELD_RE = re.compile(r"\{([a-z_]+)\}")


class RenameError(Exception):
    pass


def validate(template: str) -> str:
    template = (template or "").strip()
    if not template:
        raise RenameError("The template is empty")
    if template.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", template) or ".." in re.split(r"[\\/]", template):
        raise RenameError("The template must be a relative path without ..")
    unknown = sorted(set(_FIELD_RE.findall(template)) - set(FIELDS))
    if unknown:
        raise RenameError(f"Unknown field(s): {', '.join(unknown)}")
    if template.count("[") != template.count("]"):
        raise RenameError("Unbalanced [ ] optional section")
    last = re.split(r"[\\/]", template)[-1]
    if not _FIELD_RE.search(last):
        raise RenameError("The file name part needs at least one field, or every file would get the same name")
    return template


def _clean_name(stem: str) -> str:
    """The name without tempo and key stamps, so stamping twice does not repeat them."""
    previous = None
    while previous != stem:
        previous = stem
        stem = _STAMP.sub("", stem).strip(" _-")
    return stem or previous or ""


def fields_for(path: Path, tags: dict[str, list[str]], analysis: dict[str, Any] | None, counter: int) -> dict[str, str]:
    def first(key: str) -> str:
        return (tags.get(key) or [""])[0].strip()

    def num(raw: str, width: int) -> str:
        match = re.match(r"\d+", raw or "")
        return match.group(0).zfill(width) if match else ""

    totals = re.match(r"\d+/(\d+)", first("discnumber") or "")
    disc = num(first("discnumber"), 1)
    if totals and totals.group(1) == "1":
        disc = ""
    year = re.match(r"\d{4}", first("originaldate") or first("date") or "")
    analysis = analysis or {}
    bpm = (analysis.get("tempo") or {}).get("bpm")
    tag_bpm = num(first("bpm"), 1)
    key_info = analysis.get("key") or {}
    key = first("initialkey") or key_info.get("key") or ""
    kind = (analysis.get("kind") or {}).get("kind") or ""
    return {
        "artist": first("artist") or first("albumartist"), "albumartist": first("albumartist") or first("artist"),
        "album": first("album"), "title": first("title") or path.stem, "track": num(first("tracknumber"), 2),
        "disc": disc, "year": year.group(0) if year else "", "genre": first("genre"), "label": first("label"),
        "catno": first("catalognumber"), "composer": first("composer"),
        "bpm": tag_bpm or (str(int(round(bpm))) if bpm else ""), "key": key,
        "camelot": key_info.get("camelot") or "", "kind": {"one-shot": "One-shots", "loop": "Loops"}.get(kind, ""),
        "name": _clean_name(path.stem), "folder": path.parent.name, "ext": path.suffix[1:].lower(),
        "counter": str(counter).zfill(3),
    }


def _files(paths: list[Path], recursive: bool) -> list[Path]:
    out: list[Path] = []
    for target in paths:
        if target.is_dir():
            pattern = target.rglob("*") if recursive else target.iterdir()
            out.extend(sorted(p for p in pattern if p.is_file() and p.suffix.lower() in tag_io.WRITABLE_EXTS
                              | {".aif", ".wv", ".ape", ".m4a"} and not p.name.startswith("._")))
        elif target.is_file():
            out.append(target)
    return list(dict.fromkeys(out))


def plan(paths: list[Path], template: str, *, destination: Path | None = None, recursive: bool = True,
         analyse: bool = False, spaces: str = " ", case: str = "keep", max_files: int = 20000) -> dict[str, Any]:
    template = validate(template)
    if spaces not in {" ", "_", "-", ""}:
        raise RenameError("spaces must be a space, _ or -")
    needs_analysis = bool(set(_FIELD_RE.findall(template)) & ANALYSIS_FIELDS)
    files = _files(paths, recursive)
    if len(files) > max_files:
        raise RenameError(f"That is {len(files):,} files; choose at most {max_files:,} at once")
    rows: list[dict[str, Any]] = []
    for counter, item in enumerate(files, start=1):
        row: dict[str, Any] = {"path": str(item), "status": "ok"}
        try:
            tags = tag_io.read(item) if item.suffix.lower() in tag_io.WRITABLE_EXTS else {}
        except Exception:  # noqa: BLE001
            tags = {}
        analysis = None
        if needs_analysis:
            from audiotheca import music_analysis

            analysis = music_analysis.stored(item)
            if analysis is None and analyse:
                try:
                    analysis = music_analysis.cached(item)
                except Exception as exc:  # noqa: BLE001
                    row["note"] = f"Could not analyse: {exc}"
        fields = fields_for(item, tags, analysis, counter)
        missing = [f for f in _FIELD_RE.findall(re.sub(r"\[[^\[\]]*\]", "", template)) if not fields.get(f)]
        relative = naming_template.render(template, fields, collapse=False)
        if spaces != " ":
            relative = "/".join(seg.replace(" ", spaces) for seg in relative.split("/"))
        if case == "lower":
            relative = relative.lower()
        elif case == "title":
            relative = "/".join(seg.title() for seg in relative.split("/"))
        base = destination or item.parent
        target = base.joinpath(*relative.split("/")).with_name(relative.split("/")[-1][:200] + item.suffix) \
            if relative else item
        row.update({"target": str(target), "fields": fields})
        if missing:
            row["status"], row["missing"] = "missing", missing
        elif target == item:
            row["status"] = "same"
        rows.append(row)
    seen: dict[str, int] = {}
    for row in rows:
        if row["status"] == "ok":
            key = row["target"].lower()
            seen[key] = seen.get(key, 0) + 1
    sources = {r["path"].lower() for r in rows}
    for row in rows:
        if row["status"] != "ok":
            continue
        if seen[row["target"].lower()] > 1:
            row["status"] = "collision"
        elif Path(row["target"]).exists() and row["target"].lower() not in sources:
            row["status"] = "exists"
        elif Path(row["target"]).exists() and row["target"].lower() != row["path"].lower():
            row["status"] = "collision"
    counts: dict[str, int] = {}
    for row in rows:
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    return {"template": template, "rows": rows, "summary": counts, "needs_analysis": needs_analysis}


def _sidecars(path: Path) -> list[Path]:
    return [path.with_suffix(ext) for ext in SIDECARS if path.with_suffix(ext).is_file()] + \
        [p for p in (Path(str(path) + ".asd"), Path(str(path) + ".reapeaks")) if p.is_file()]


def apply(planned: dict[str, Any]) -> dict[str, Any]:
    moved: list[dict[str, Any]] = []
    failed: list[dict[str, str]] = []
    for row in planned["rows"]:
        if row["status"] != "ok":
            continue
        source, target = Path(row["path"]), Path(row["target"])
        try:
            if not source.is_file():
                raise RenameError("The file is gone")
            if target.exists() and str(target).lower() != str(source).lower():
                raise RenameError("A file with that name appeared")
            created = []
            parent = target.parent
            while not parent.exists():
                created.append(str(parent))
                parent = parent.parent
            target.parent.mkdir(parents=True, exist_ok=True)
            pairs = [(source, target)]
            for side in _sidecars(source):
                suffix = side.name[len(source.stem):] if side.name.startswith(source.stem) else side.suffix
                side_target = target.parent / (target.stem + suffix)
                if not side_target.exists():
                    pairs.append((side, side_target))
            done = []
            for a, b in pairs:
                os.replace(a, b)
                done.append({"from": str(a), "to": str(b)})
            moved.append({"path": str(source), "moves": done, "created": created})
        except (OSError, RenameError) as exc:
            failed.append({"path": str(source), "error": str(exc)})
    for row in moved:
        _prune_empty(Path(row["path"]).parent)
    batch = tag_io.record_batch(BATCH_FOLDER, "rename", moved, {"label": planned["template"]}) if moved else None
    return {"batch": batch, "moved": len(moved), "failed": failed}


def _prune_empty(folder: Path, stop_at: int = 3) -> None:
    for _ in range(stop_at):
        try:
            if folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()
                folder = folder.parent
                continue
        except OSError:
            pass
        break


def undo(batch: str) -> dict[str, Any]:
    path, data = tag_io.load_batch(BATCH_FOLDER, batch)
    restored, conflicts = 0, []
    for row in data.get("files") or []:
        ok = True
        for move in reversed(row["moves"]):
            a, b = Path(move["from"]), Path(move["to"])
            if not b.is_file() or (a.exists() and str(a).lower() != str(b).lower()):
                conflicts.append({"path": move["to"], "error": "Moved or replaced since; left where it is"})
                ok = False
                continue
            a.parent.mkdir(parents=True, exist_ok=True)
            os.replace(b, a)
        restored += int(ok)
    created = {f for row in data.get("files") or [] for f in row.get("created") or []}
    for folder in sorted(created, key=lambda f: -len(Path(f).parts)):
        _prune_empty(Path(folder), stop_at=1)
    tag_io.mark_undone(path, data)
    return {"restored": restored, "conflicts": conflicts}
