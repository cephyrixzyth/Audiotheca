"""Stage UI-approved duplicate discards to _delete-canidates."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from api.execute_paths import validate_execute_path
from api.decisions import ApprovedPlan, approval_identities, decision_lock, load_plan
from api.path_logic import logical_path_from_parts, logical_path_parts
from audiotheca.config import IGNORE_BINS, INVESTIGATION_BUCKETS
from audiotheca.transaction_ledger import committed_discards_by_revision, guarded_move, new_batch_id
from audiotheca.duplicate_feedback import ExecutedDelete, is_group_rejected, record_executed_deletes

SECTION_BINS = frozenset("abcdefghijklmnopqrstuvwxyz=")
# Wrapper dirs under library root — not section bins (e.g. _software, _audio)
ROOT_WRAPPER_PREFIXES = ("_software", "_audio", "_dedupe")
# Known library-root bins — do not treat as library boundary when inferring root
LIBRARY_ROOT_BINS = IGNORE_BINS | {"_requiresinvestigation"}
INVESTIGATION_SUB_BUCKETS = frozenset(INVESTIGATION_BUCKETS)


def _is_root_wrapper(part: str) -> bool:
    lowered = part.lower()
    return any(lowered.startswith(prefix) for prefix in ROOT_WRAPPER_PREFIXES)


def infer_library_root(path: Path) -> Path | None:
    """Infer library root from a duplicate member path.

    Uses the first top-level section bin (a-z, =) after drive/wrapper segments.
    Nested single-letter folders deeper in a product tree must not shrink the root.
    """
    parts = logical_path_parts(path)
    section_hits = [index for index, part in enumerate(parts) if part in SECTION_BINS]
    if section_hits:
        return logical_path_from_parts(parts[: section_hits[0]])

    for index, part in enumerate(parts):
        if part == "_requiresinvestigation":
            return logical_path_from_parts(parts[:index])
        if part in LIBRARY_ROOT_BINS:
            return logical_path_from_parts(parts[:index])
        if part in INVESTIGATION_SUB_BUCKETS or _is_root_wrapper(part):
            continue
        if part.startswith("_"):
            return logical_path_from_parts(parts[:index])
    return None


def _content(identity) -> str | None:
    """Content hash from an approval identity ``[st_dev, st_ino, content_hash]``."""
    return identity[2] if identity and len(identity) == 3 else None


def _aliased(identities) -> bool:
    """Two members resolve to one object now, so staging a copy would take the keeper too."""
    objects = [tuple(identity[:2]) for identity in identities if identity]
    return len(set(objects)) < len(objects)


def _annotate_project_usage(results: list[dict]) -> int:
    """Mark rows whose discard is referenced by an indexed DAW project.

    Staging still goes ahead (the copy is only moved to the staging folder and
    can be undone), but the review shows which projects would lose a file.
    """
    try:
        from audiotheca.daw_projects import usage_for_paths

        usage = usage_for_paths([row["path"] for row in results if row.get("path")])["usage"]
    except Exception:  # noqa: BLE001 - a broken index must never block staging
        return 0
    for row in results:
        hit = usage.get(row.get("path", ""))
        if hit:
            row["used_by_projects"] = hit["count"]
            row["projects"] = hit["projects"]
    return sum(1 for row in results if row.get("ok") and row.get("used_by_projects"))


def stage_approved_duplicates(
    stamp: str,
    *,
    dry_run: bool = True,
    root: str | None = None,
    candidate: ApprovedPlan | None = None,
) -> dict:
    with decision_lock():
        return _stage(stamp, dry_run=dry_run, root=root, plan=candidate if candidate is not None else load_plan(stamp))


def _stage(stamp: str, *, dry_run: bool, root: str | None, plan: ApprovedPlan | None) -> dict:
    if not plan or not plan.duplicate_decisions:
        return {
            "ok": False,
            "error": "No approved keeper plan saved for this run",
            "results": [],
        }

    library_root: Path | None = None
    if root:
        validated_root, root_err = validate_execute_path(root, must_exist=True, label="root")
        if root_err:
            return {"ok": False, "error": root_err, "results": []}
        library_root = validated_root

    if library_root is None:
        for row in plan.duplicate_decisions:
            for candidate in [row.keeper_path, *row.discard_paths]:
                if not candidate:
                    continue
                library_root = infer_library_root(Path(candidate))
                if library_root:
                    break
            if library_root:
                break

    if library_root is None:
        return {
            "ok": False,
            "error": "Could not infer library root — pass root in request body",
            "results": [],
        }

    if plan.stamp != stamp:
        return {"ok": False, "error": "Plan belongs to another run", "results": []}
    delete_dir = library_root / "_delete-canidates"
    if delete_dir.is_symlink():
        return {"ok": False, "error": "Staging directory is a link", "results": []}
    paths = [Path(p).resolve() for row in plan.duplicate_decisions for p in [row.keeper_path, *row.discard_paths]]
    distinct = set(paths)
    if len(distinct) < len(paths) or any(parent in distinct for path in paths for parent in path.parents):
        return {"ok": False, "error": "Overlapping keeper and discard paths. Review the plan.", "staged": 0, "results": []}
    staged_receipts = committed_discards_by_revision(stamp)
    reserved = set()
    results: list[dict] = []
    executed_rows: list[ExecutedDelete] = []
    batch_id = new_batch_id()

    for decision in plan.duplicate_decisions:
        members = [decision.keeper_path, *decision.discard_paths]
        error = None
        revision = hashlib.sha256(json.dumps([decision.dedup_key, decision.identities, decision.keeper_path],
                                             sort_keys=True).encode()).hexdigest()
        receipts = staged_receipts.get(revision, {})
        locations = {p: receipts[p]["dst"] if p in receipts and not os.path.lexists(p) else p for p in members}
        verified = approval_identities(locations.values())
        # Compare contents only. Device and inode numbers are not stable on every library
        # volume (Unraid's /mnt/user reissues them, pooled drives renumber on rename), so a
        # group approved minutes earlier would otherwise always read as "changed".
        expected = {p: _content(identity) for p, identity in decision.identities.items()}
        current = {p: _content(verified.get(location)) for p, location in locations.items()}
        if is_group_rejected(decision.dedup_key, members):
            error = "Group has been rejected"
        elif any(not Path(p).resolve().is_relative_to(library_root.resolve()) or
                 Path(p).resolve() == library_root.resolve() or Path(p).resolve().is_relative_to(delete_dir.resolve())
                 for p in members):
            error = "Group member outside the selected library or already staged"
        elif not decision.identities or current != expected:
            error = "Group member is missing, changed, or lacks approved identity. Review and save again."
        elif _aliased(verified.get(location) for location in locations.values()):
            error = "Group members are the same file on disk (a link). Review and save again."
        if error:
            results.extend({"dedup_key": decision.dedup_key, "path": p, "ok": False, "error": error}
                           for p in decision.discard_paths)
            continue
        for discard in decision.discard_paths:
            if locations[discard] != discard:
                continue
            src, path_err = validate_execute_path(discard, must_exist=True)
            if path_err or src is None:
                results.append({
                    "dedup_key": decision.dedup_key,
                    "path": discard,
                    "ok": False,
                    "error": path_err or "invalid path",
                })
                continue

            dst = delete_dir / src.name
            if dst.exists() or dst in reserved:
                stem, ext = (src.stem, src.suffix) if src.is_file() else (src.name, "")
                suffix = 1
                while dst.exists() or dst in reserved:
                    dst = delete_dir / f"{stem}_{suffix}{ext}"
                    suffix += 1

            reserved.add(dst)
            if dry_run:
                results.append({
                    "dedup_key": decision.dedup_key,
                    "path": str(src),
                    "ok": True,
                    "dry_run": True,
                    "staged_to": str(dst),
                })
            else:
                ok, move_err = guarded_move(
                    src,
                    dst,
                    batch_id=batch_id,
                    op="stage_duplicate",
                    dry_run=False,
                    expected_identity=decision.identities[discard][2],
                    meta={"dedup_key": decision.dedup_key, "stamp": stamp, "plan_revision": revision},
                )
                if ok:
                    results.append({
                        "dedup_key": decision.dedup_key,
                        "path": str(src),
                        "ok": True,
                        "dry_run": False,
                        "staged_to": str(dst),
                        "batch_id": batch_id,
                    })
                else:
                    results.append({
                        "dedup_key": decision.dedup_key,
                        "path": str(src),
                        "ok": False,
                        "error": move_err or "move failed",
                    })
                    continue

            executed_rows.append(
                ExecutedDelete(
                    discard_path=str(src),
                    keeper_path=decision.keeper_path,
                    dedup_key=decision.dedup_key,
                    staged_to=str(dst),
                    dry_run=dry_run,
                    stamp=stamp,
                )
            )

    if executed_rows and not dry_run:
        record_executed_deletes(executed_rows)

    in_projects = _annotate_project_usage(results)
    ok_count = sum(1 for row in results if row.get("ok"))
    return {
        "in_projects": in_projects,
        "ok": ok_count > 0 and ok_count == len(results),
        "dry_run": dry_run,
        "library_root": str(library_root),
        "delete_dir": str(delete_dir),
        "batch_id": batch_id,
        "staged": ok_count,
        "failed": len(results) - ok_count,
        "results": results,
    }
