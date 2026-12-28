"""User restructure corrections — destination overrides and section approvals."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from api.paths import report_dir
from audiotheca.local_storage import serialized_store, write_json
from pathlib import Path

FEEDBACK_VERSION = 1
FEEDBACK_DIR = report_dir() / "feedback"
GLOBAL_PATH = FEEDBACK_DIR / "restructure_feedback.json"
HINTS_PATH = FEEDBACK_DIR / "restructure_hints.json"


def normalize_path(path: str) -> str:
    """Stable feedback key (lowercase, / separators) — no Path.resolve()."""
    from api.path_logic import normalize_logical_path

    return normalize_logical_path(path)


@dataclass
class RestructureCorrection:
    path: str
    action: str
    value: str = ""
    stamp: str = ""
    created: str = ""
    item_name: str = ""
    old_destination: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class RestructureStore:
    version: int = FEEDBACK_VERSION
    updated: str = ""
    path_dest_overrides: dict[str, str] = field(default_factory=dict)
    section_approvals: dict[str, list[str]] = field(default_factory=dict)
    reviewed_moves: dict[str, dict[str, dict[str, dict]]] = field(default_factory=dict)
    active_approval_stamp: str = ""
    corrections: list[RestructureCorrection] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "version": self.version,
            "updated": self.updated,
            "path_dest_overrides": self.path_dest_overrides,
            "section_approvals": self.section_approvals,
            "reviewed_moves": self.reviewed_moves,
            "active_approval_stamp": self.active_approval_stamp,
            "corrections": [row.to_dict() for row in self.corrections],
        }


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_store() -> RestructureStore:
    if not GLOBAL_PATH.is_file():
        return RestructureStore()
    data = json.loads(GLOBAL_PATH.read_text(encoding="utf-8"))
    return RestructureStore(
        version=int(data.get("version", FEEDBACK_VERSION)),
        updated=data.get("updated", ""),
        path_dest_overrides={
            normalize_path(str(k)): str(v)
            for k, v in (data.get("path_dest_overrides") or {}).items()
        },
        section_approvals=data.get("section_approvals", {}),
        reviewed_moves=data.get("reviewed_moves", {}),
        active_approval_stamp=data.get("active_approval_stamp", ""),
        corrections=[RestructureCorrection(**row) for row in data.get("corrections", [])],
    )


def save_store(store: RestructureStore) -> Path:
    FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
    store.updated = _now_iso()
    write_json(GLOBAL_PATH, store.to_dict())
    export_engine_hints(store)
    return GLOBAL_PATH


def get_dest_override(path: str, store: RestructureStore | None = None) -> str | None:
    store = store or load_store()
    return store.path_dest_overrides.get(normalize_path(path))


def get_section_approvals(stamp: str | None = None, store: RestructureStore | None = None) -> set[str]:
    store = store or load_store()
    key = stamp or store.active_approval_stamp
    if not key:
        return set()
    return set(store.section_approvals.get(key, []))


@serialized_store(lambda: GLOBAL_PATH)
def set_active_approval_stamp(stamp: str) -> RestructureStore:
    store = load_store()
    store.active_approval_stamp = stamp
    save_store(store)
    return store


@serialized_store(lambda: GLOBAL_PATH)
def apply_dest_override(
    *,
    path: str,
    relative_dest: str,
    stamp: str = "",
    item_name: str = "",
    old_destination: str = "",
) -> RestructureStore:
    store = load_store()
    norm = normalize_path(path)
    rel = relative_dest.strip().replace("\\", "/").strip("/")
    store.path_dest_overrides[norm] = rel
    store.corrections.append(
        RestructureCorrection(
            path=norm,
            action="override_destination",
            value=rel,
            stamp=stamp,
            created=_now_iso(),
            item_name=item_name,
            old_destination=old_destination,
        )
    )
    save_store(store)
    return store


@serialized_store(lambda: GLOBAL_PATH)
def approve_section(*, stamp: str, section: str) -> RestructureStore:
    from api import report_loader, security
    from audiotheca.move_approval import capture_move

    store = load_store()
    rows, _ = report_loader.load_restructure(stamp, limit=None, offset=0)
    reviews = {}
    for row in rows:
        if row.section != section or row.status != "READY":
            continue
        dest = Path(row.planned_destination)
        if get_dest_override(row.current_path, store):
            try:
                src = security.ensure_library_path(row.current_path)
                root = next(root for root in security.library_roots() if security.is_path_under(src, root))
                dest, _ = apply_override_to_paths(root, row.current_path, dest, "", store)
            except (OSError, ValueError):
                continue
        reviews[row.current_path] = capture_move(row.current_path, dest)
    store.reviewed_moves.setdefault(stamp, {})[section] = reviews
    sections = store.section_approvals.setdefault(stamp, [])
    if section not in sections:
        sections.append(section)
        sections.sort()
    store.active_approval_stamp = stamp
    store.corrections.append(
        RestructureCorrection(
            path="",
            action="approve_section",
            value=section,
            stamp=stamp,
            created=_now_iso(),
        )
    )
    save_store(store)
    return store


@serialized_store(lambda: GLOBAL_PATH)
def clear_section_approval(*, stamp: str, section: str) -> RestructureStore:
    store = load_store()
    sections = store.section_approvals.get(stamp, [])
    store.section_approvals[stamp] = [s for s in sections if s != section]
    store.reviewed_moves.get(stamp, {}).pop(section, None)
    save_store(store)
    return store


def apply_override_to_paths(
    root: Path,
    current_path: str,
    dest_path: Path,
    relative_dest: str,
    store: RestructureStore | None = None,
) -> tuple[Path, str]:
    """Return (dest_path, relative_dest) after user override, if any."""
    override = get_dest_override(current_path, store)
    if not override:
        return dest_path, relative_dest
    from api.security import _sanitize_relative_dest

    rel = _sanitize_relative_dest(override, root.resolve())
    new_dest = root.resolve() / Path(*rel.split("/"))
    return new_dest, rel


def export_engine_hints(store: RestructureStore | None = None) -> Path:
    store = store or load_store()
    hints = {
        "version": FEEDBACK_VERSION,
        "updated": store.updated or _now_iso(),
        "path_dest_overrides": store.path_dest_overrides,
        "section_approvals": store.section_approvals,
        "active_approval_stamp": store.active_approval_stamp,
    }
    FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
    write_json(HINTS_PATH, hints)
    return HINTS_PATH


def get_state_for_ui(stamp: str) -> dict:
    store = load_store()
    return {
        "stamp": stamp,
        "path_dest_overrides": store.path_dest_overrides,
        "section_approvals": store.section_approvals.get(stamp, []),
        "active_approval_stamp": store.active_approval_stamp,
        "corrections": [row.to_dict() for row in store.corrections if row.stamp == stamp],
    }
