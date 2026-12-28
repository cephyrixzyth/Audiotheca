"""Routing mixin for DeduplicationEngine."""
from __future__ import annotations

import json
import re
import shutil
from datetime import datetime
from pathlib import Path

from audiotheca.investigation_feedback import (
    apply_hints_to_item,
    get_bucket_override,
    merged_bucket_map,
)
from audiotheca.sm_metadata import build_sm_fields
from audiotheca.ucs_map import parse_ucs_filename

from audiotheca.config import *  # noqa: F403
from audiotheca.helpers import _squash
from audiotheca.naming_template import active_template as active_naming_template
from audiotheca.naming_template import fields_for as naming_fields
from audiotheca.naming_template import render as render_naming_template
from audiotheca.platform_routing import prefix_destination


class RoutingMixin:
    # ------------------------------------------------------------------
    # Destinations & file operations
    # ------------------------------------------------------------------

    @staticmethod
    def clean_folder_name(name: str) -> str:
        return re.sub(r'[\\/*?:"<>|]', "", name).strip()

    def _vendor_in_database(self, company: str | None) -> bool:
        if not company:
            return False
        squashed = _squash(company)
        return any(_squash(vendor) == squashed for vendor in self.vendor_aliases)

    @staticmethod
    def _is_sample_pack_section(section: str) -> bool:
        lowered = (section or "").lower()
        return any(marker in lowered for marker in SAMPLE_PACK_SECTION_MARKERS)

    @staticmethod
    def _looks_like_sample_kit_part(name: str) -> bool:
        return bool(GENERIC_SAMPLE_NAME_PATTERN.search(name.strip()))

    @staticmethod
    def _is_scene_release_code(name: str) -> bool:
        stem = name.strip("= #")
        if SCENE_RELEASE_PATTERN.match(stem):
            return True
        if len(stem) <= 14 and sum(ch.isdigit() for ch in stem) >= len(stem) // 2:
            if re.match(r"^[a-z0-9=\-]+$", stem, re.I):
                return True
        return False

    def _confirmed_base_vendors(self, all_items: list[dict]) -> dict[str, str]:
        mapping: dict[str, str] = {}
        for item in all_items:
            if item.get("company") and item.get("id_confidence") == "CONFIRMED":
                base = item.get("base_name", "")
                if len(base) >= MIN_BASE_NAME_LEN and base not in GENERIC_BASE_NAMES:
                    mapping[base] = item["company"]
        return mapping

    def _confirmed_base_paths(self, all_items: list[dict]) -> dict[str, str]:
        """Map base_name → best CONFIRMED product path (for parent linking)."""
        best: dict[str, tuple[int, str]] = {}
        for item in all_items:
            if item.get("company") and item.get("id_confidence") == "CONFIRMED":
                base = item.get("base_name", "")
                if len(base) < MIN_BASE_NAME_LEN or base in GENERIC_BASE_NAMES:
                    continue
                path = str(item.get("path", ""))
                if not path:
                    continue
                size = int(item.get("size") or 0)
                prev = best.get(base)
                if not prev or size > prev[0]:
                    best[base] = (size, path)
        return {base: path for base, (_size, path) in best.items()}

    def _apply_likely_component_parent(
        self,
        item: dict,
        confirmed_paths: dict[str, str],
    ) -> None:
        """Auto-link _likely_component items to their parent product path."""
        if item.get("parent_link"):
            return
        base = item.get("base_name", "")
        parent = confirmed_paths.get(base)
        if parent and str(item.get("path", "")) != parent:
            item["parent_link"] = parent
            item["inferred_parent"] = True

    def classify_investigation(
        self,
        item: dict,
        *,
        conflict_bases: set[str],
        confirmed_bases: dict[str, str],
    ) -> tuple[str, str]:
        """Return (bucket_folder, human_reason) for an investigation item."""
        bucket_override = get_bucket_override(str(item.get("path", "")), self.investigation_store)
        if bucket_override:
            buckets = merged_bucket_map(self.investigation_store)
            return bucket_override, buckets.get(bucket_override, "User bucket override")

        name_lower = item["original_name"].lower()
        base = item.get("base_name", "")

        if base in conflict_bases:
            return "_vendor_conflict", INVESTIGATION_BUCKETS["_vendor_conflict"]

        if (
            item.get("company")
            and item.get("id_confidence") == "TENTATIVE"
            and not self._vendor_in_database(item["company"])
        ):
            return "_unverified_vendor", INVESTIGATION_BUCKETS["_unverified_vendor"]

        if name_lower in LIBRARY_INTERNAL_DIRS or base in GENERIC_BASE_NAMES:
            if name_lower in LIBRARY_INTERNAL_DIRS or base in {
                "documentation", "license", "licenseagreement", "updateonly", "update",
                "singleinstruments", "samplerinstruments", "presets", "samples",
            }:
                return "_library_internal", INVESTIGATION_BUCKETS["_library_internal"]

        if base and base in confirmed_bases:
            return "_likely_component", (
                f"{INVESTIGATION_BUCKETS['_likely_component']} "
                f"(matches {confirmed_bases[base]})"
            )

        if self._is_scene_release_code(item["original_name"]):
            path_str = str(item.get("path", ""))
            if path_str:
                parent_name = Path(path_str).parent.name
                if parent_name and not self._is_scene_release_code(parent_name):
                    parent_match = self._match_vendor_detailed(parent_name)
                    if parent_match:
                        return "_likely_component", (
                            f"{INVESTIGATION_BUCKETS['_likely_component']} "
                            f"(scene id under {parent_name})"
                        )
            return "_scene_release_id", INVESTIGATION_BUCKETS["_scene_release_id"]

        size_mb = item.get("size", 0) / (1024 * 1024)
        if size_mb < 50 and re.search(
            r"(?i)\b(?:preset|presets|patch|patches|midi|samples|loops|fxp|aupreset)\b",
            item["original_name"],
        ):
            return "_preset_or_snippet", INVESTIGATION_BUCKETS["_preset_or_snippet"]

        section = item.get("source_bin", "")
        if self._is_sample_pack_section(section):
            name = item["original_name"]
            company_key = _squash(item.get("company") or "")
            if self._looks_like_sample_kit_part(name):
                return "_sample_pack", INVESTIGATION_BUCKETS["_sample_pack"]
            if company_key in RELEASE_FILENAME_BLOCKLIST:
                return "_sample_pack", INVESTIGATION_BUCKETS["_sample_pack"]
            if not item.get("company") and len(name.split()) <= 3:
                return "_sample_pack", INVESTIGATION_BUCKETS["_sample_pack"]

        if len(base) < MIN_BASE_NAME_LEN or base in GENERIC_BASE_NAMES:
            return "_generic_name", INVESTIGATION_BUCKETS["_generic_name"]

        if (
            not item.get("company")
            and self._is_sample_pack_section(section)
            and self._looks_like_sample_kit_part(item["original_name"])
        ):
            return "_sample_pack", INVESTIGATION_BUCKETS["_sample_pack"]

        return "_unknown_vendor", INVESTIGATION_BUCKETS["_unknown_vendor"]

    def _needs_investigation(self, item: dict) -> bool:
        if item.get("skip_investigation"):
            return False
        if item.get("parent_link"):
            return False
        if item["is_tonex"]:
            return False
        company = item.get("company")
        if not company:
            return True
        return (
            ROUTE_UNKNOWN_TENTATIVE_TO_INVESTIGATION
            and item.get("id_confidence") == "TENTATIVE"
            and not self._vendor_in_database(company)
        )

    def compute_destination(
        self,
        item: dict,
        *,
        conflict_bases: set[str] | None = None,
        confirmed_bases: dict[str, str] | None = None,
    ) -> tuple[Path, str, str, str]:
        """
        Returns (dest_path, relative_dest, status, investigation_bucket).
        investigation_bucket is empty when not routed to investigation.
        """
        item = apply_hints_to_item(item, self.investigation_store)
        company_name = item["company"]
        safe_company = self.clean_folder_name(company_name) if company_name else ""

        if item["is_tonex"]:
            target_bin = self.tonex_dir
            safe_company = safe_company or "Unknown_Creator"
        elif self._needs_investigation(item):
            bucket, _reason = self.classify_investigation(
                item,
                conflict_bases=conflict_bases or set(),
                confirmed_bases=confirmed_bases or {},
            )
            dest_path = self.investigate_dir / bucket / item["original_name"]
            relative_dest = f"_requiresinvestigation/{bucket}/{item['original_name']}"
            dest_path, relative_dest = self._apply_platform_lane(item, dest_path, relative_dest)
            return dest_path, relative_dest, "NEEDS REVIEW", bucket
        elif safe_company:
            target_bin = self.root_dir / item["source_bin"]
        else:
            bucket, _reason = self.classify_investigation(
                item,
                conflict_bases=conflict_bases or set(),
                confirmed_bases=confirmed_bases or {},
            )
            dest_path = self.investigate_dir / bucket / item["original_name"]
            relative_dest = f"_requiresinvestigation/{bucket}/{item['original_name']}"
            dest_path, relative_dest = self._apply_platform_lane(item, dest_path, relative_dest)
            return dest_path, relative_dest, "NEEDS REVIEW", bucket

        template = None if item["is_tonex"] else active_naming_template()
        if template:
            relative_dest = render_naming_template(
                template,
                naming_fields(
                    name=item["original_name"],
                    vendor=safe_company,
                    bin_name=target_bin.name,
                    version_key=str(item.get("version_key") or ""),
                ),
            )
            if relative_dest:
                dest_path = self.root_dir.joinpath(*relative_dest.split("/"))
                dest_path, relative_dest = self._apply_platform_lane(item, dest_path, relative_dest)
                return dest_path, relative_dest, "READY", ""

        dest_dir = target_bin / safe_company
        if safe_company.lower() == item["original_name"].lower():
            dest_path = dest_dir
            relative_dest = f"{target_bin.name}/{safe_company}"
        else:
            dest_path = dest_dir / item["original_name"]
            relative_dest = f"{target_bin.name}/{safe_company}/{item['original_name']}"

        dest_path, relative_dest = self._apply_platform_lane(item, dest_path, relative_dest)
        return dest_path, relative_dest, "READY", ""

    def _apply_platform_lane(
        self,
        item: dict,
        dest_path: Path,
        relative_dest: str,
    ) -> tuple[Path, str]:
        lane = item.get("platform_lane")
        if lane and not self.scan_options.skip("quarantine"):
            self._inc("quarantined")
            return prefix_destination(self.root_dir, dest_path, relative_dest, lane)
        return dest_path, relative_dest

    def _note_moved_from(self, folder: Path) -> None:
        """Remember a folder this run moved something out of (see the Phase 4 purge)."""
        moved = getattr(self, "_moved_from", None)
        if moved is None:
            moved = self._moved_from = set()
        moved.add(Path(folder))

    def move_and_merge(self, src: str | Path, dst: str | Path) -> bool:
        from audiotheca.transaction_ledger import guarded_move, new_batch_id

        src_path = Path(src)
        dst_path = Path(dst)

        if self.dry_run:
            return True

        batch_id = getattr(self, "_move_batch_id", None) or new_batch_id()
        self._move_batch_id = batch_id

        try:
            if not dst_path.exists():
                ok, err = guarded_move(
                    src_path,
                    dst_path,
                    batch_id=batch_id,
                    op="move_and_merge",
                    dry_run=False,
                )
                if not ok:
                    self.logger.error("move_and_merge failed %s -> %s: %s", src_path, dst_path, err)
                    self._inc("errors")
                else:
                    self._note_moved_from(src_path.parent)
                return ok

            # Preflight the full merge tree so we do not partially move then fail.
            collision = self._merge_collision(src_path, dst_path)
            if collision is not None:
                self.logger.warning("Merge collision: %s already exists in %s", collision.name, dst_path)
                return False

            ok = True
            for item in list(src_path.iterdir()):
                source_item = src_path / item.name
                target_item = dst_path / item.name
                if source_item.is_dir():
                    if not self.move_and_merge(source_item, target_item):
                        ok = False
                else:
                    moved, err = guarded_move(
                        source_item,
                        target_item,
                        batch_id=batch_id,
                        op="move_and_merge_child",
                        dry_run=False,
                    )
                    if not moved:
                        self.logger.error(
                            "move_and_merge child failed %s -> %s: %s",
                            source_item,
                            target_item,
                            err,
                        )
                        self._inc("errors")
                        ok = False
                    else:
                        self._note_moved_from(src_path)

            if src_path.exists() and not any(src_path.iterdir()):
                try:
                    src_path.rmdir()
                    self._note_moved_from(src_path.parent)
                except OSError as exc:
                    self.logger.warning("Could not remove empty source %s: %s", src_path, exc)
                    ok = False
            return ok
        except (OSError, PermissionError, shutil.Error) as exc:
            self.logger.error("move_and_merge failed %s -> %s: %s", src_path, dst_path, exc)
            self._inc("errors")
            return False

    def _merge_collision(self, src_path: Path, dst_path: Path) -> Path | None:
        """Return the first source entry that would collide under dst_path (recursive)."""
        if not dst_path.exists():
            return None
        for item in src_path.iterdir():
            target_item = dst_path / item.name
            if item.is_dir():
                if target_item.exists() and target_item.is_file():
                    return item
                if target_item.exists() and target_item.is_dir():
                    nested = self._merge_collision(item, target_item)
                    if nested is not None:
                        return nested
            elif target_item.exists():
                return item
        return None

    def safe_move(self, src: Path, dst: Path, *, expected_identity: str | None = None,
                  exact_destination: bool = False) -> bool:
        from audiotheca.transaction_ledger import guarded_move, new_batch_id

        if self.dry_run:
            return True
        batch_id = getattr(self, "_move_batch_id", None) or new_batch_id()
        self._move_batch_id = batch_id
        final_dst = Path(dst)
        if not exact_destination and final_dst.exists():
            # Keep a file's extension when the name is taken: kit.zip -> kit_1.zip, not kit.zip_1.
            is_file = Path(src).is_file()
            stem = final_dst.stem if is_file else final_dst.name
            ext = final_dst.suffix if is_file else ""
            parent = final_dst.parent
            suffix = 1
            while final_dst.exists():
                final_dst = parent / f"{stem}_{suffix}{ext}"
                suffix += 1
        ok, err = guarded_move(
            Path(src),
            final_dst,
            batch_id=batch_id,
            op="safe_move",
            expected_identity=expected_identity,
            dry_run=False,
        )
        if not ok:
            self.logger.error("safe_move failed %s -> %s: %s", src, final_dst, err)
            self._inc("errors")
        else:
            self._note_moved_from(Path(src).parent)
        return ok

    def write_sidecar_metadata(self, folder_path: Path, original_data: dict) -> None:
        if self.dry_run or folder_path.is_file():
            return
        ucs_hints = original_data.get("ucs_hints") or parse_ucs_filename(original_data["original_name"])
        sm_fields = build_sm_fields(original_data, ucs=ucs_hints)
        metadata = {
            "original_name": original_data["original_name"],
            "original_path": str(original_data["path"]),
            "detected_company": original_data["company"],
            "version_key": original_data["version_key"],
            "base_name": original_data["base_name"],
            "is_tonex": original_data["is_tonex"],
            "investigation_bucket": original_data.get("investigation_bucket", ""),
            "parent_link": original_data.get("parent_link", ""),
            "ucs_hints": ucs_hints if ucs_hints.get("ucs_aligned") else {},
            "soundminer": sm_fields,
            "engine_version": ENGINE_VERSION,
            "processed_date": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }
        try:
            with open(folder_path / "_audit_info.json", "w", encoding="utf-8") as handle:
                json.dump(metadata, handle, indent=4)
        except OSError as exc:
            self.logger.warning("Could not write metadata for %s: %s", folder_path, exc)

