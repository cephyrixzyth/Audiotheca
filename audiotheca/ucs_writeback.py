"""UCS write-back — batch rename sound effects to the Universal Category System and tag them.

UCS filenames look like ``CatID_FXName_CreatorID_SourceID[_UserData].wav``,
for example ``DOORWood_Creaky Door Open Slow_JD_BackyardSFX.wav``.

* **Rename** moves go through the transaction ledger (op ``ucs_rename``), so a
  batch can be undone from the audit log like any other move.
* **Metadata** writes an iXML chunk (``<USER>`` CATID / CATEGORY / SUBCATEGORY /
  FXNAME / CREATORID / SOURCEID plus ``<UCS>``) into WAV/BWF files. The original
  file is copied to ``dedupe_reports/ucs_backups/<batch>/`` first and
  ``undo_metadata`` restores it. Audio sample data is verified unchanged.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import struct
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from api.paths import report_dir

BACKUP_ROOT = report_dir() / "ucs_backups"
_CATID_RE = re.compile(r"^[A-Z]{2,8}[A-Za-z]{1,12}$")
_FIELD_ILLEGAL = re.compile(r'[_<>:"/\\|?*\x00-\x1f]')
_WAV_EXTS = {".wav", ".bwf"}
_MAX_RIFF = 0xFFFFFFFF


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clean(text: str, *, limit: int = 60) -> str:
    text = _FIELD_ILLEGAL.sub(" ", text or "")
    return re.sub(r"\s+", " ", text).strip()[:limit]


def split_catid(cat_id: str) -> tuple[str, str]:
    """``DOORWood`` → (``DOOR``, ``Wood``): the upper-case prefix is the category."""
    match = re.match(r"^([A-Z]+)([A-Z][a-z].*|[a-z].*)?$", cat_id)
    if not match:
        return cat_id, ""
    return match.group(1), match.group(2) or ""


def fx_name_from(stem: str) -> str:
    stem = re.sub(r"(?i)[_\-.]+", " ", stem)
    return _clean(stem.title() if stem.islower() or stem.isupper() else stem)


def ucs_name(*, cat_id: str, fx_name: str, creator_id: str, source_id: str, user_data: str = "",
             ext: str = ".wav") -> str:
    if not _CATID_RE.match(cat_id or ""):
        raise ValueError("CatID must look like DOORWood: an upper-case category then a subcategory")
    parts = [cat_id, _clean(fx_name), _clean(creator_id, limit=20), _clean(source_id, limit=40)]
    if not all(parts):
        raise ValueError("CatID, FX name, creator ID and source ID are all required")
    if user_data:
        parts.append(_clean(user_data, limit=40))
    return "_".join(parts) + ext.lower()


def _row_values(raw: str, overrides: dict[str, dict[str, str]] | None, **defaults: str) -> dict[str, str]:
    """Per-file values from the batch editor grid, falling back to the batch-wide ones."""
    own = (overrides or {}).get(raw) or {}
    return {key: str(own.get(key) or "").strip() or value for key, value in defaults.items()}


def plan(paths: list[str], *, cat_id: str, creator_id: str, source_id: str, user_data: str = "",
         fx_names: dict[str, str] | None = None, overrides: dict[str, dict[str, str]] | None = None) -> dict[str, Any]:
    from audiotheca.ucs_map import parse_ucs_filename

    rows: list[dict[str, Any]] = []
    targets: dict[str, int] = {}
    for raw in paths:
        path = Path(raw)
        values = _row_values(raw, overrides, cat_id=cat_id, creator_id=creator_id, source_id=source_id,
                             user_data=user_data, fx_name=(fx_names or {}).get(raw) or fx_name_from(path.stem))
        fx = values["fx_name"]
        try:
            new_name = ucs_name(cat_id=values["cat_id"], fx_name=fx, creator_id=values["creator_id"],
                                source_id=values["source_id"], user_data=values["user_data"],
                                ext=path.suffix or ".wav")
            error = ""
        except ValueError as exc:
            new_name, error = "", str(exc)
        target = str(path.with_name(new_name)) if new_name else ""
        targets[target.lower()] = targets.get(target.lower(), 0) + 1
        rows.append({"path": raw, "name": path.name, "fx_name": fx, "cat_id": values["cat_id"],
                     "creator_id": values["creator_id"], "source_id": values["source_id"],
                     "user_data": values["user_data"], "new_name": new_name, "target": target,
                     "already_ucs": parse_ucs_filename(path.name).get("ucs_aligned", False), "error": error,
                     "unchanged": new_name == path.name})
    for row in rows:
        if row["target"] and targets[row["target"].lower()] > 1:
            # Number clashing FX names so every file stays unique.
            row["error"] = row["error"] or "Two files would get the same name; give them distinct FX names"
        elif row["target"] and os.path.lexists(row["target"]) and not row["unchanged"]:
            row["error"] = row["error"] or "A file with the new name already exists"
    return {"cat_id": cat_id, "rows": rows, "ok": sum(1 for r in rows if not r["error"] and not r["unchanged"]),
            "errors": sum(1 for r in rows if r["error"])}


def apply_renames(planned: dict[str, Any], *, batch_id: str | None = None) -> dict[str, Any]:
    from audiotheca import transaction_ledger as ledger

    batch = batch_id or ledger.new_batch_id()
    results = []
    for row in planned["rows"]:
        if row["error"] or row["unchanged"] or not row["target"]:
            continue
        ok, error = ledger.guarded_move(Path(row["path"]), Path(row["target"]), batch_id=batch, op="ucs_rename",
                                        meta={"cat_id": row.get("cat_id") or planned["cat_id"]})
        results.append({"path": row["path"], "target": row["target"], "ok": ok, "error": error})
    return {"batch_id": batch, "renamed": sum(1 for r in results if r["ok"]),
            "failed": sum(1 for r in results if not r["ok"]), "results": results}


# ── iXML metadata ────────────────────────────────────────────────────────────


def _chunks(path: Path) -> tuple[bytes, list[tuple[bytes, int, int]]]:
    """RIFF form type and (id, payload offset, payload size) for every chunk."""
    with path.open("rb") as handle:
        header = handle.read(12)
        if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
            raise ValueError("Not a RIFF/WAVE file (RF64 and W64 are not supported)")
        form = header[8:12]
        chunks = []
        size = path.stat().st_size
        offset = 12
        while offset + 8 <= size:
            handle.seek(offset)
            chunk_id, length = struct.unpack("<4sI", handle.read(8))
            chunks.append((chunk_id, offset + 8, length))
            offset += 8 + length + (length % 2)
    return form, chunks


def _audio_digest(path: Path) -> str:
    _form, chunks = _chunks(path)
    data = [c for c in chunks if c[0] == b"data"]
    if not data:
        raise ValueError("WAV file has no data chunk")
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        handle.seek(data[0][1])
        remaining = data[0][2]
        while remaining > 0:
            block = handle.read(min(remaining, 1024 * 1024))
            if not block:
                break
            hasher.update(block)
            remaining -= len(block)
    return hasher.hexdigest()


EXTRA_FIELDS = {"description": "DESCRIPTION", "keywords": "KEYWORDS", "designer": "DESIGNER", "library": "LIBRARY",
                "microphone": "MICROPHONE", "location": "LOCATION", "rec_medium": "RECMEDIUM", "show": "SHOW",
                "notes": "NOTES", "url": "URL", "vendor_category": "VENDORCATEGORY"}


def ixml_payload(*, cat_id: str, fx_name: str, creator_id: str, source_id: str, user_data: str = "",
                 extra: dict[str, str] | None = None) -> bytes:
    from audiotheca.ucs_map import category_label

    category, sub = split_catid(cat_id)
    fields = {
        "CATID": cat_id, "CATEGORY": category_label(category), "SUBCATEGORY": sub, "FXNAME": fx_name,
        "CREATORID": creator_id, "SOURCEID": source_id, "USERDATA": user_data,
    }
    for key, tag in EXTRA_FIELDS.items():
        value = str((extra or {}).get(key) or "").strip()
        if value:
            fields[tag] = value[:2000]
    user = "".join(f"<{k}>{escape(v)}</{k}>" for k, v in fields.items() if v)
    xml = (f'<?xml version="1.0" encoding="UTF-8"?><BWFXML><IXML_VERSION>2.10</IXML_VERSION>'
           f"<USER>{user}</USER><UCS>{user}</UCS></BWFXML>")
    return xml.encode("utf-8")


def write_ixml(path: Path, payload: bytes) -> None:
    """Rewrite ``path`` with its iXML chunk replaced. Audio data is verified unchanged."""
    form, chunks = _chunks(path)
    before = _audio_digest(path)
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".ucs", dir=path.parent)
    temp = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as out, path.open("rb") as src:
            out.write(b"RIFF\0\0\0\0" + form)
            for chunk_id, offset, length in chunks:
                if chunk_id == b"iXML":
                    continue
                src.seek(offset - 8)
                remaining = 8 + length + (length % 2)
                while remaining > 0:
                    block = src.read(min(remaining, 1024 * 1024))
                    if not block:
                        break
                    out.write(block)
                    remaining -= len(block)
            out.write(b"iXML" + struct.pack("<I", len(payload)) + payload + (b"\0" if len(payload) % 2 else b""))
            total = out.tell()
            if total - 8 > _MAX_RIFF:
                raise ValueError("File would exceed the 4 GB RIFF limit")
            out.seek(4)
            out.write(struct.pack("<I", total - 8))
            out.flush()
            os.fsync(out.fileno())
        if _audio_digest(temp) != before:
            raise OSError("Audio data changed while writing metadata")
        shutil.copystat(path, temp)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _identity(path: Path) -> str:
    from audiotheca.file_integrity import content_identity

    return content_identity(path)


def apply_metadata(paths: list[str], *, cat_id: str, creator_id: str, source_id: str, user_data: str = "",
                   fx_names: dict[str, str] | None = None,
                   overrides: dict[str, dict[str, str]] | None = None) -> dict[str, Any]:
    """Write iXML to each WAV after backing it up.

    The manifest records, per file, the backup and the identities before and after the
    write, so undo can tell a file it may restore from one somebody edited afterwards.
    """
    batch = datetime.now().strftime("%Y%m%d_%H%M%S_") + hashlib.sha1(os.urandom(8)).hexdigest()[:6]
    backup_dir = BACKUP_ROOT / batch
    manifest: list[dict[str, Any]] = []
    results = []
    for raw in paths:
        path = Path(raw)
        if path.suffix.lower() not in _WAV_EXTS:
            results.append({"path": raw, "ok": False, "error": "Only WAV/BWF files take iXML metadata"})
            continue
        row: dict[str, Any] | None = None
        try:
            backup_dir.mkdir(parents=True, exist_ok=True)
            backup = backup_dir / f"{len(manifest):05d}_{path.name}"
            original = _identity(path)
            shutil.copy2(path, backup)
            if _identity(backup) != original:
                raise OSError("Backup does not match the file; nothing was written")
            row = {"path": str(path), "backup": str(backup), "original_identity": original,
                   "write_status": "pending"}
            manifest.append(row)
            _write_manifest(backup_dir, {"files": manifest})
            values = _row_values(raw, overrides, cat_id=cat_id, creator_id=creator_id, source_id=source_id,
                                 user_data=user_data, fx_name=(fx_names or {}).get(raw) or fx_name_from(path.stem))
            extra = {k: str(v) for k, v in ((overrides or {}).get(raw) or {}).items() if k in EXTRA_FIELDS}
            write_ixml(path, ixml_payload(cat_id=values["cat_id"], fx_name=values["fx_name"],
                                          creator_id=values["creator_id"], source_id=values["source_id"],
                                          user_data=values["user_data"], extra=extra))
            row.update(write_status="written", written_identity=_identity(path))
            _write_manifest(backup_dir, {"files": manifest})
            results.append({"path": raw, "ok": True})
        except (OSError, ValueError) as exc:
            if row is not None:
                row.update(write_status="failed", write_error=str(exc))
                _write_manifest(backup_dir, {"files": manifest})
            results.append({"path": raw, "ok": False, "error": str(exc)})
    return {"batch": batch if manifest else None, "written": sum(1 for r in results if r["ok"]),
            "failed": sum(1 for r in results if not r["ok"]), "results": results}


def _manifest_path(batch: str) -> Path:
    if not re.fullmatch(r"\d{8}_\d{6}_[0-9a-f]{6}", batch or ""):
        raise ValueError("Unknown metadata batch")
    return BACKUP_ROOT / batch / "manifest.json"


def _write_manifest(folder: Path, data: dict[str, Any]) -> None:
    """Replace the manifest atomically so a crash leaves the old or the new version."""
    data.setdefault("created", _now_iso())
    path = folder / "manifest.json"
    fd, temp_name = tempfile.mkstemp(prefix=".manifest.", suffix=".json", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    finally:
        Path(temp_name).unlink(missing_ok=True)


def record_renames(batch: str | None, renames: dict[str, Any]) -> None:
    """Point metadata rows at the files' post-rename paths so undo checks the real target."""
    if not batch:
        return
    manifest = _manifest_path(batch)
    data = json.loads(manifest.read_text(encoding="utf-8"))
    moved = {str(Path(r["path"])): r["target"] for r in renames.get("results", []) if r.get("ok")}
    for row in data.get("files", []):
        target = moved.get(str(Path(row.get("effective_path") or row["path"])))
        if target:
            row["effective_path"] = target
    _write_manifest(manifest.parent, data)


def list_metadata_batches() -> list[dict[str, Any]]:
    out = []
    if not BACKUP_ROOT.is_dir():
        return out
    for folder in BACKUP_ROOT.iterdir():
        manifest = folder / "manifest.json"
        if manifest.is_file():
            try:
                data = json.loads(manifest.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            files = data.get("files", [])
            out.append({"batch": folder.name, "created": data.get("created"), "files": len(files),
                        "restored": bool(data.get("restored")),
                        "conflicts": sum(1 for row in files if row.get("restore_status") == "conflict")})
    out.sort(key=lambda row: row.get("created") or "", reverse=True)
    return out[:50]


def _restore_row(row: dict[str, Any]) -> tuple[str, str]:
    """Restore one file. Return (status, reason): restored, unchanged or conflict."""
    from audiotheca.cross_volume import rename_exclusive

    target = Path(row.get("effective_path") or row["path"])
    backup = Path(row["backup"])
    original, written = row.get("original_identity"), row.get("written_identity")
    if not original:
        return "conflict", "unverified"
    if not os.path.lexists(target) and row.get("effective_path") and os.path.lexists(row["path"]):
        # The batch's rename was undone first: the tagged file is back at its old name.
        target = Path(row["path"])
    claim = target.with_name(f".{target.name}.ucs-undo")
    staged = target.with_name(f".{target.name}.ucs-restore")
    if not os.path.lexists(target) and os.path.lexists(claim):
        # An earlier undo stopped after claiming the file. Put the claimed file back first.
        staged.unlink(missing_ok=True)
        rename_exclusive(claim, target)
    if not os.path.lexists(target):
        return "conflict", "missing"
    try:
        current = _identity(target)
    except (OSError, ValueError):
        return "conflict", "changed"
    if current == original:
        return "unchanged", ""
    if row.get("write_status") != "written" or current != written:
        return "conflict", "changed"
    if not backup.is_file() or _identity(backup) != original:
        return "conflict", "backup"
    # Claim the target so a save that lands now cannot be overwritten, then re-check it.
    if os.path.lexists(claim) or os.path.lexists(staged):
        return "conflict", "busy"
    rename_exclusive(target, claim)
    try:
        if _identity(claim) != written:
            rename_exclusive(claim, target)
            return "conflict", "changed"
        shutil.copy2(backup, staged)
        with staged.open("r+b") as handle:
            os.fsync(handle.fileno())
        if _identity(staged) != original:
            raise OSError("Restored copy did not verify")
        rename_exclusive(staged, target)
    except BaseException:
        staged.unlink(missing_ok=True)
        if not os.path.lexists(target):
            rename_exclusive(claim, target)
        raise
    try:
        claim.unlink()
    except PermissionError:
        # Windows refuses to delete a read-only file; the claim holds only what the batch wrote.
        os.chmod(claim, stat.S_IWRITE | stat.S_IREAD)
        claim.unlink()
    _follow_rename_receipt(target)
    return "restored", ""


def _follow_rename_receipt(target: Path) -> None:
    """Point a committed UCS rename at the restored file so the rename can still be undone."""
    from audiotheca import transaction_ledger as ledger
    from audiotheca.cross_volume import object_id

    for row in ledger._load_entries():
        if (row.get("op") == "ucs_rename" and row.get("status") == "committed"
                and Path(row.get("dst", "")) == target):
            ledger._append({"id": row["id"], "batch_id": row["batch_id"], "status": "committed",
                            "ts": _now_iso(), "identity": _identity(target), "object_id": object_id(target),
                            "note": "UCS tags undone; receipt follows the restored file"})


def undo_metadata(batch: str) -> dict[str, Any]:
    """Restore files the batch wrote, file by file.

    Only a file that still holds exactly what the batch wrote is restored. Files edited,
    moved or deleted since, and legacy rows without identities, are reported as conflicts
    and their backups kept. Rows already restored are not replayed on retry.
    """
    from audiotheca.local_storage import locked

    manifest_path = _manifest_path(batch)
    # One undo per batch at a time, so two requests cannot overwrite each other's row status.
    with locked(manifest_path.with_suffix(".lock")):
        return _undo_locked(batch, manifest_path)


def _undo_locked(batch: str, manifest_path: Path) -> dict[str, Any]:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    restored, conflicts, errors = 0, [], []
    for row in data.get("files", []):
        if row.get("restore_status") in {"restored", "unchanged"}:
            continue
        try:
            status, reason = _restore_row(row)
        except (OSError, ValueError) as exc:
            status, reason = "conflict", "failed"
            errors.append({"path": row.get("path"), "error": str(exc)})
        row["restore_status"] = status
        row["restore_reason"] = reason
        row["restore_checked"] = _now_iso()
        if status == "restored":
            restored += 1
        elif status == "conflict":
            conflicts.append({"path": row.get("effective_path") or row.get("path"), "reason": reason,
                              "backup": row.get("backup")})
        _write_manifest(manifest_path.parent, data)
    if conflicts:
        data.pop("restored", None)
        data["partial"] = _now_iso()
    else:
        data["restored"] = _now_iso()
        data.pop("partial", None)
    _write_manifest(manifest_path.parent, data)
    return {"batch": batch, "restored": restored, "conflicts": conflicts, "errors": errors,
            "complete": not conflicts}
