"""Execute UI-approved restructure sections from a saved plan CSV."""

from __future__ import annotations

from pathlib import Path

from api import report_loader, security
from api.execute_paths import validate_execute_path
from api.paths import report_dir
from audiotheca.local_storage import locked
from audiotheca.move_approval import reviewed_identity
from audiotheca.transaction_ledger import guarded_move, new_batch_id
from audiotheca import restructure_feedback as rst_fb


def execute_approved_sections(
    stamp: str,
    *,
    dry_run: bool = True,
    root: str | None = None,
) -> dict:
    # One restructure at a time: a second request must see the files where the first left them.
    with locked(report_dir() / "restructure_execute.lock"):
        return _execute(stamp, dry_run=dry_run, root=root)


def _execute(stamp: str, *, dry_run: bool, root: str | None) -> dict:
    store = rst_fb.load_store()
    approved = rst_fb.get_section_approvals(stamp, store)
    if not approved:
        return {
            "ok": False,
            "error": "No sections approved for this run — approve sections in Restructure tab first",
            "results": [],
        }

    items, _total = report_loader.load_restructure(stamp, limit=None, offset=0)
    targets = [row for row in items if row.section in approved and row.status == "READY"]

    if not targets:
        return {
            "ok": False,
            "error": "No READY items in approved sections",
            "results": [],
        }

    library_root: Path | None = None
    if root:
        validated_root, root_err = validate_execute_path(root, must_exist=True, label="root")
        if root_err:
            return {"ok": False, "error": root_err, "results": []}
        library_root = validated_root

    results: list[dict] = []
    batch_id = new_batch_id()

    for row in targets:
        src, src_err = validate_execute_path(row.current_path, must_exist=True)
        if src_err or src is None:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": False,
                "error": src_err or "invalid source path",
            })
            continue

        if not root:
            library_root = next(r for r in security.library_roots() if security.is_path_under(src, r))

        dest_path = Path(row.planned_destination)
        try:
            rel = str(dest_path.relative_to(library_root)).replace("\\", "/")
        except ValueError:
            rel = row.planned_destination
        try:
            dest, rel = rst_fb.apply_override_to_paths(
                library_root, row.current_path, dest_path, rel, store,
            )
        except (OSError, ValueError) as exc:
            results.append({"path": row.current_path, "section": row.section, "ok": False, "error": str(exc)})
            continue

        _, dest_err = validate_execute_path(str(dest), must_exist=False, label="destination")
        if dest_err:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": False,
                "error": dest_err,
            })
            continue

        if not src.exists():
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": False,
                "error": "source not found",
            })
            continue

        review = store.reviewed_moves.get(stamp, {}).get(row.section, {}).get(row.current_path, {})
        try:
            identity = reviewed_identity(review, src, dest, preview=dry_run)
        except (ValueError, OSError) as exc:
            results.append({"path": row.current_path, "section": row.section,
                            "ok": False, "error": str(exc), "destination": str(dest)})
            continue

        if src == dest:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": True,
                "dry_run": dry_run,
                "destination": str(dest),
                "relative_dest": rel,
                "already_in_place": True,
            })
            continue

        if dry_run:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": True,
                "dry_run": True,
                "destination": str(dest),
                "relative_dest": rel,
            })
            continue

        ok, move_err = guarded_move(
            src,
            dest,
            batch_id=batch_id,
            op="restructure",
            expected_identity=identity,
            dry_run=False,
            meta={"section": row.section, "stamp": stamp},
        )
        if ok:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": True,
                "dry_run": False,
                "destination": str(dest),
                "relative_dest": rel,
                "batch_id": batch_id,
            })
        else:
            results.append({
                "path": row.current_path,
                "section": row.section,
                "ok": False,
                "error": move_err or "move failed",
            })

    for result in results:
        if not result["ok"]:
            result["error"] += " — review again and reapprove this section"
    ok_count = sum(1 for row in results if row.get("ok"))
    fail_count = len(results) - ok_count
    return {
        "ok": fail_count == 0 and ok_count > 0,
        "partial": ok_count > 0 and fail_count > 0,
        "dry_run": dry_run,
        "stamp": stamp,
        "approved_sections": sorted(approved),
        "library_root": str(library_root) if library_root else None,
        "batch_id": batch_id,
        "moved": ok_count,
        "failed": fail_count,
        "results": results,
    }
