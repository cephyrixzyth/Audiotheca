"""Execute UI-approved scene renames from a saved plan CSV."""

from __future__ import annotations

from api import report_loader
from api.execute_paths import validate_execute_path
from audiotheca.move_approval import reviewed_identity
from audiotheca.transaction_ledger import guarded_move, new_batch_id
from audiotheca import scene_feedback as scene_fb


def execute_approved_renames(
    stamp: str,
    *,
    dry_run: bool = True,
) -> dict:
    store = scene_fb.load_store()
    approved = scene_fb.get_approved_paths(stamp, store)
    if not approved:
        return {
            "ok": False,
            "error": "No scene renames approved — approve rows in Scene Renames tab first",
            "results": [],
        }

    plan = report_loader.load_scene_renames(stamp)
    targets = [row for row in plan if scene_fb.normalize_path(row.source_path) in approved]

    if not targets:
        return {
            "ok": False,
            "error": "Approved paths not found in scene rename plan",
            "results": [],
        }

    results: list[dict] = []
    batch_id = new_batch_id()

    for row in targets:
        src, src_err = validate_execute_path(row.source_path, must_exist=True)
        if src_err or src is None:
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": False,
                "error": src_err or "invalid source path",
            })
            continue

        proposed = scene_fb.get_proposed_name(
            row.source_path,
            row.proposed_name,
            store,
            stamp=stamp,
        )
        if not scene_fb.is_plain_name(proposed):
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": False,
                "error": "new name cannot contain a folder separator",
            })
            continue
        dest = src.parent / proposed
        _, dest_err = validate_execute_path(str(dest), must_exist=False, label="destination")
        if dest_err:
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": False,
                "error": dest_err,
            })
            continue

        if not src.exists():
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": False,
                "error": "source not found",
            })
            continue

        review = store.reviewed_moves.get(stamp, {}).get(scene_fb.normalize_path(row.source_path), {})
        try:
            identity = reviewed_identity(review, src, dest, preview=dry_run)
        except (ValueError, OSError) as exc:
            results.append({"path": row.source_path, "scene_id": row.scene_id,
                            "ok": False, "error": str(exc), "destination": str(dest)})
            continue

        if dry_run:
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": True,
                "dry_run": True,
                "proposed_name": proposed,
                "destination": str(dest),
            })
            continue

        ok, move_err = guarded_move(
            src,
            dest,
            batch_id=batch_id,
            op="scene_rename",
            expected_identity=identity,
            dry_run=False,
            meta={"scene_id": row.scene_id, "stamp": stamp},
        )
        if ok:
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": True,
                "dry_run": False,
                "proposed_name": proposed,
                "destination": str(dest),
                "batch_id": batch_id,
            })
        else:
            results.append({
                "path": row.source_path,
                "scene_id": row.scene_id,
                "ok": False,
                "error": move_err or "move failed",
            })

    for result in results:
        if not result["ok"]:
            result["error"] += " — review again and reapprove this rename"
    ok_count = sum(1 for row in results if row.get("ok"))
    fail_count = len(results) - ok_count
    if not dry_run:
        for row in results:
            if row.get("ok") and not row.get("dry_run"):
                scene_fb.mark_executed(
                    stamp=stamp,
                    source_path=row["path"],
                    destination=str(row.get("destination", "")),
                    scene_id=str(row.get("scene_id", "")),
                )

    return {
        "ok": fail_count == 0 and ok_count > 0,
        "partial": ok_count > 0 and fail_count > 0,
        "dry_run": dry_run,
        "stamp": stamp,
        "batch_id": batch_id,
        "renamed": ok_count,
        "failed": fail_count,
        "results": results,
    }
