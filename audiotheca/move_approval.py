"""Bind a saved move approval to the reviewed object and exact destination."""

from __future__ import annotations

import os
from pathlib import Path

from api.security import ensure_library_path
from audiotheca.cross_volume import object_id
from audiotheca.file_integrity import content_identity


def capture_move(source: str, destination: Path) -> dict:
    """Offline or unverified feedback can be saved but cannot authorize a move."""
    try:
        src = ensure_library_path(source, must_exist=True)
        dst = ensure_library_path(str(destination))
        if Path(source).is_symlink() or (src != destination and os.path.lexists(destination)):
            return {}
        return {"source": str(src), "destination": str(destination), "resolved": str(dst),
                "object_id": object_id(src), "identity": content_identity(src)}
    except (OSError, ValueError):
        return {}


def reviewed_identity(review: dict, src: Path, dst: Path, *, preview: bool) -> str:
    """During execution guarded_move checks the digest again inside its lock."""
    if not all(review.get(key) for key in ("identity", "source", "object_id", "destination", "resolved")):
        raise ValueError("No verified approval")
    if (str(src.resolve()) != review["source"] or src.is_symlink()
            or object_id(src) != review["object_id"]):
        raise ValueError("Source changed since approval")
    if (str(dst) != review["destination"] or str(dst.resolve()) != review["resolved"]
            or (src != dst and os.path.lexists(dst))):
        raise ValueError("Destination changed since approval")
    if (preview or src == dst) and content_identity(src) != review["identity"]:
        raise ValueError("Source changed since approval")
    return review["identity"]
