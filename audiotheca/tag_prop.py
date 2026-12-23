"""TAG-PROP: batch metadata tag propagation to sidecar files.

Every result carries the tags before and after the change and a field-by-field
diff, so a preview can show exactly what a write would change. Files whose
tags would not change are left untouched by a live run.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from audiotheca.prop_inj import inject_properties, read_properties

MAX_PATHS = 5000


def _current_tags(target: Path) -> dict[str, str]:
    tags = read_properties(target).get("tags", {})
    if not isinstance(tags, dict):
        return {}
    return {str(k): str(v) for k, v in tags.items()}


def diff_tags(before: dict[str, str], after: dict[str, str]) -> list[dict[str, Any]]:
    """Field-level changes from *before* to *after*, sorted by key."""
    changes: list[dict[str, Any]] = []
    for key in sorted(set(before) | set(after)):
        old, new = before.get(key), after.get(key)
        if old == new:
            continue
        kind = "added" if old is None else "removed" if new is None else "changed"
        changes.append({"key": key, "old": old, "new": new, "change": kind})
    return changes


def propagate_tags(
    paths: list[str],
    tags: dict[str, str],
    *,
    remove: list[str] | None = None,
    per_file: dict[str, dict[str, str]] | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Merge *tags* into each file's sidecar and drop the keys in *remove*.

    *per_file* adds tags for single files (keyed by the path as given), such
    as values read from each file's name; they win over *tags*.
    """
    own = per_file or {}
    drop = {str(k) for k in remove or []}
    results: list[dict[str, Any]] = []
    applied = 0
    changed_files = 0
    for raw in paths[:MAX_PATHS]:
        target = Path(raw)
        if not target.is_file():
            results.append({"path": raw, "applied": False, "error": "not_a_file"})
            continue
        before = _current_tags(target)
        after = {k: v for k, v in {**before, **tags, **own.get(raw, {})}.items() if k not in drop}
        changes = diff_tags(before, after)
        if changes:
            changed_files += 1
        row: dict[str, Any] = {"path": raw, "before": before, "after": after, "changes": changes}
        if dry_run:
            results.append({**row, "applied": False, "dry_run": True, "would_merge": after})
            continue
        if not changes:
            results.append({**row, "applied": False, "unchanged": True})
            continue
        written = inject_properties(str(target), tags=after)
        results.append({**written, **row, "applied": bool(written.get("applied"))})
        if written.get("applied"):
            applied += 1
    return {
        "total": len(paths),
        "changed": changed_files,
        "applied": applied,
        "dry_run": dry_run,
        "truncated": len(paths) > MAX_PATHS,
        "results": results,
    }


def restore_tags(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Write each file's exact tag set back (used to undo a propagation)."""
    restored = 0
    results: list[dict[str, Any]] = []
    for item in items[:MAX_PATHS]:
        path = str(item.get("path", ""))
        tags = item.get("tags") or {}
        if not isinstance(tags, dict):
            results.append({"path": path, "applied": False, "error": "tags must be an object"})
            continue
        row = inject_properties(path, tags={str(k): str(v) for k, v in tags.items()})
        results.append(row)
        if row.get("applied"):
            restored += 1
    return {"total": len(items), "restored": restored, "results": results}
