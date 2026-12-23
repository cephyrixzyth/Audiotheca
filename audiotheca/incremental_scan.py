"""Incremental scan — skip unchanged category sections between runs."""

from __future__ import annotations

import hashlib
import json
import stat
import os
from pathlib import Path
from typing import Any

SECTION_CACHE_KEY = "sections"
# Findings the scan worker records beside an item, kept with the cached item so
# an unchanged section reports them again.
SECTION_COEXISTENCE_KEY = "section_coexistence"
SECTION_TRUNCATIONS_KEY = "section_truncations"
# Scene-wrapper notes from target discovery, kept per section.
SECTION_WRAPPERS_KEY = "wrapper_issues"
# Bump when cached section items change shape or meaning. Older entries are
# ignored, which re-reads those sections from the per-item cache (no cold scan).
# 2: items carry their coexistence/truncation findings; platform tags are only
#    stripped from names as whole words.
SECTION_FORMAT = 2


def tree_signature(root: Path) -> str | None:
    """Fingerprint nested names and native metadata without following symbolic links."""
    digest = hashlib.sha256()
    todo = [root]
    try:
        while todo:
            path = todo.pop()
            info = path.lstat()
            digest.update(os.fsencode(path.relative_to(root)) + b"\0")
            # Inode numbers are left out on purpose: Unraid's /mnt/user (FUSE), SMB
            # and NFS reissue them for unchanged files, which made every section
            # look changed and the incremental cache never hit.
            digest.update(f"{info.st_mode}/{info.st_size}/{info.st_mtime_ns}/{info.st_ctime_ns}\0".encode())
            if stat.S_ISDIR(info.st_mode):
                todo.extend(sorted(path.iterdir(), reverse=True))
    except OSError:
        return None
    return digest.hexdigest()


def load_section_cache(cache: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return dict(cache.get(SECTION_CACHE_KEY) or {})


def section_unchanged(section_dir: Path, section_cache: dict[str, dict[str, Any]]) -> bool:
    """True when section nested metadata matches the saved snapshot."""
    key = str(section_dir.resolve())
    cached = section_cache.get(key)
    if not cached:
        return False
    mtime = tree_signature(section_dir)
    if mtime is None:
        return False
    return cached.get("signature") == mtime


def rules_signature(routes: list[tuple[Any, Any, Any]]) -> str:
    """Fingerprint the vendor rules that identification used.

    Cached section items carry the vendor each item was identified as. When the
    rules change (a user vendor rule, an imported catalog, a vendor database
    update), unchanged files still need identifying again.
    """
    digest = hashlib.sha256()
    for vendor, pattern, strong in routes:
        text = getattr(pattern, "pattern", pattern)
        digest.update(f"{vendor}\0{text}\0{int(bool(strong))}\n".encode("utf-8", "surrogatepass"))
    return digest.hexdigest()


def cached_section_items(
    section_dir: Path,
    section_cache: dict[str, dict[str, Any]],
    *,
    signature: str | None = None,
    rules: str | None = None,
) -> list[dict] | None:
    """Return previously scanned items for an unchanged section, or None."""
    key = str(section_dir.resolve())
    cached = section_cache.get(key)
    if not cached:
        return None
    if cached.get("format") != SECTION_FORMAT:
        return None
    if rules is not None and cached.get("rules") != rules:
        return None
    # Callers that already walked the section pass its signature so the tree is
    # not walked twice (each walk stats every file, which is slow on a NAS).
    mtime = signature if signature is not None else tree_signature(section_dir)
    if mtime is None or cached.get("signature") != mtime:
        return None
    items = cached.get("items")
    # Copies: the engine turns paths back into Path objects and later phases
    # edit items in place, and neither may reach the cache that is saved again.
    return [dict(item) for item in items] if items else None


def cached_section_extra(section_dir: Path, section_cache: dict[str, dict[str, Any]], name: str) -> list[dict]:
    """Section-level rows saved beside a section's items (see ``update_section_cache``)."""
    cached = section_cache.get(str(section_dir.resolve())) or {}
    return [dict(row) for row in cached.get(name) or [] if isinstance(row, dict)]


def update_section_cache(
    cache: dict[str, Any],
    section_dir: Path,
    items: list[dict],
    *,
    before_scan: str | None = None,
    rules: str | None = None,
    extra: dict[str, list[dict]] | None = None,
) -> None:
    """Persist section snapshot for next incremental run."""
    mtime = tree_signature(section_dir)
    if mtime is None or (before_scan is not None and before_scan != mtime):
        return
    sections = cache.setdefault(SECTION_CACHE_KEY, {})
    # Store serializable subset — paths and scan fields only.
    slim = []
    for item in items:
        slim.append(
            {
                k: (str(v) if isinstance(v, Path) else v)
                for k, v in item.items()
                if k != "info" or isinstance(v, dict)
            }
        )
    entry: dict[str, Any] = {"format": SECTION_FORMAT, "signature": mtime, "items": slim}
    if rules is not None:
        entry["rules"] = rules
    for name, rows in (extra or {}).items():
        if rows:
            entry[name] = rows
    sections[str(section_dir.resolve())] = entry


def invalidate_sections(cache: dict[str, Any], path: Path) -> list[str]:
    """Drop cached sections that contain ``path`` or sit inside it."""
    sections = cache.get(SECTION_CACHE_KEY) or {}
    try:
        target = path.resolve()
    except OSError:
        target = path
    dropped = []
    for key in list(sections):
        section = Path(key)
        if section == target or section in target.parents or target in section.parents:
            del sections[key]
            dropped.append(key)
    return dropped


def export_section_cache(cache: dict[str, Any]) -> str:
    return json.dumps(cache.get(SECTION_CACHE_KEY) or {}, indent=2)
