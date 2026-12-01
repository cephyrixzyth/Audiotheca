"""Duplicate identification: content manifests, archive listings, consolidation.

Covers the false negatives and false positives found in the Nov 28 audit:
renamed packs with unknown vendors were never grouped, a half-copied pack with
the same name was rated HIGH + MATCH (eligible for auto staging), byte-identical
archives were reported twice, and an unverified LOW archive pair hid the real
vendor|name group for the same paths.
"""

from __future__ import annotations

import random
import zipfile
from pathlib import Path

import pytest

from audiotheca.content_signature import (
    ManifestBuilder,
    compare_manifests,
    manifest_for_archive,
    manifest_for_folder,
    manifest_from_entries,
    parse_7z_slt,
    sketch_jaccard,
)
from audiotheca.dedupe_blocking import find_size_blocked_pairs
from audiotheca.content_hash import full_hash
from main import DeduplicationEngine


def _pack(root: Path, n: int, seed: int, *, drop: int = 0, extra: int = 0, sub: str = "") -> Path:
    rnd = random.Random(seed)
    target = root / sub if sub else root
    target.mkdir(parents=True, exist_ok=True)
    for i in range(n):
        data = rnd.randbytes(220_000 + i * 1000)
        if i < drop:
            continue
        (target / f"hit_{i:02d}.wav").write_bytes(data)
    bonus = random.Random(seed + 1000)
    for i in range(extra):
        (target / f"bonus_{i:02d}.wav").write_bytes(bonus.randbytes(190_000 + i))
    return root


@pytest.fixture
def engine(tmp_path):
    return DeduplicationEngine(tmp_path / "lib", dry_run=True, max_workers=1)


def _scan(engine, paths: list[Path], section: str = "s") -> list[dict]:
    return [engine._scan_worker(path, section) for path in paths]


# ---------------------------------------------------------------------------
# Manifest primitives
# ---------------------------------------------------------------------------


class TestManifest:
    def test_junk_and_empty_files_ignored(self):
        with_junk = manifest_from_entries(
            [("a.wav", 10), ("b.wav", 20), (".DS_Store", 6), ("release.nfo", 99), ("._a.wav", 4), ("empty.wav", 0)]
        )
        clean = manifest_from_entries([("a.wav", 10), ("b.wav", 20)])
        assert with_junk["loose_sig"] == clean["loose_sig"]
        assert with_junk["file_count"] == 2

    def test_layout_change_keeps_loose_signature(self):
        flat = manifest_from_entries([("a.wav", 10), ("b.wav", 20)])
        nested = manifest_from_entries([("Samples/a.wav", 10), ("Samples/Kicks/b.wav", 20)])
        assert flat["tree_sig"] != nested["tree_sig"]
        assert flat["loose_sig"] == nested["loose_sig"]
        assert compare_manifests(flat, nested)["relation"] == "SAME_FILES_MOVED"

    def test_case_and_separator_insensitive(self):
        win = manifest_from_entries([("Kit\\Snare.WAV", 5)])
        posix = manifest_from_entries([("kit/snare.wav", 5)])
        assert win["tree_sig"] == posix["tree_sig"]

    def test_size_difference_breaks_identity(self):
        a = manifest_from_entries([("a.wav", 10), ("b.wav", 20)])
        b = manifest_from_entries([("a.wav", 10), ("b.wav", 21)])
        assert a["loose_sig"] != b["loose_sig"]

    def test_subset_detected(self):
        full = manifest_from_entries([(f"f{i}.wav", 1000 + i) for i in range(40)])
        half = manifest_from_entries([(f"f{i}.wav", 1000 + i) for i in range(20)])
        cmp = compare_manifests(full, half)
        assert cmp["relation"] == "SUBSET"
        assert cmp["containment"] >= 0.95

    def test_near_identical_large_pack(self):
        base = [(f"f{i}.wav", 1000 + i) for i in range(2000)]
        a = manifest_from_entries(base)
        b = manifest_from_entries(base[:-40] + [(f"new{i}.wav", 5 + i) for i in range(40)])
        cmp = compare_manifests(a, b)
        assert cmp["relation"] == "NEAR_IDENTICAL"
        assert 0.9 <= cmp["jaccard"] < 1.0

    def test_unrelated_packs(self):
        a = manifest_from_entries([(f"a{i}.wav", 1000 + i) for i in range(30)])
        b = manifest_from_entries([(f"b{i}.wav", 1000 + i) for i in range(30)])
        assert compare_manifests(a, b)["relation"] == "DIFFERENT"

    def test_sketch_is_bounded(self):
        m = manifest_from_entries([(f"f{i}.wav", i + 1) for i in range(5000)])
        assert len(m["sketch"]) == 128
        assert sketch_jaccard(m["sketch"], m["sketch"]) == 1.0

    def test_empty_builder(self):
        assert ManifestBuilder().finalize() == {}
        assert compare_manifests({}, {})["relation"] == "UNKNOWN"


class TestArchiveListing:
    def test_zip_listing_strips_single_root(self, tmp_path):
        folder = _pack(tmp_path / "Pack", 5, 1)
        archive = tmp_path / "Pack.zip"
        with zipfile.ZipFile(archive, "w") as handle:
            for file in folder.iterdir():
                handle.write(file, f"Pack/{file.name}")
            handle.writestr("Pack/", "")
        listed = manifest_for_archive(archive)
        walked = manifest_for_folder(folder)
        assert listed["tree_sig"] == walked["tree_sig"]

    def test_unlistable_archive(self, tmp_path):
        bogus = tmp_path / "broken.zip"
        bogus.write_bytes(b"not a zip")
        assert manifest_for_archive(bogus) == {}
        rar = tmp_path / "pack.rar"
        rar.write_bytes(b"Rar!")
        assert manifest_for_archive(rar, None) == {}

    def test_parse_7z_slt(self):
        text = (
            "Path = Pack\nFolder = +\nSize = 0\n\n"
            "Path = Pack/a.wav\nFolder = -\nSize = 123\nAttributes = A\n\n"
            "Path = Pack/b.wav\nFolder = -\nSize = 456\n"
        )
        assert parse_7z_slt(text) == [("Pack/a.wav", 123), ("Pack/b.wav", 456)]


# ---------------------------------------------------------------------------
# Engine passes
# ---------------------------------------------------------------------------


class TestScanManifest:
    def test_scan_worker_attaches_manifest(self, engine, tmp_path):
        folder = _pack(tmp_path / "lib" / "s" / "Some Pack", 6, 3, sub="Samples")
        item = _scan(engine, [folder])[0]
        manifest = item["manifest"]
        assert manifest["file_count"] == 6
        assert manifest["loose_sig"] == manifest_for_folder(folder)["loose_sig"]
        assert manifest["truncated"] is False


class TestContentTwins:
    def test_renamed_unknown_vendor_pack_found(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        a = _pack(section / "Silent Thunder Drums", 10, 7)
        b = _pack(section / "STD_Collection_FINAL", 10, 7)
        items = _scan(engine, [a, b])
        assert all(engine.build_dedup_key(item) is None for item in items)  # name key can't see them
        groups = engine.find_content_twin_groups(items)
        assert len(groups) == 1
        group = groups[0]
        assert group["group_kind"] == "IDENTICAL_CONTENT"
        assert group["confidence"] == "HIGH"
        assert group["content_check"] == "MATCH"
        assert "same 10 files" in group["evidence"]

    def test_same_names_and_sizes_but_different_bytes_not_grouped(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        a = _pack(section / "Pack One", 8, 1)
        b = _pack(section / "Pack Two", 8, 2)  # same file names + sizes, other bytes
        items = _scan(engine, [a, b])
        assert items[0]["manifest"]["loose_sig"] == items[1]["manifest"]["loose_sig"]
        assert engine.find_content_twin_groups(items) == []

    def test_same_size_edit_outside_sample_is_not_reported_as_identical(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        first = _pack(section / "Pack A", 8, 7)
        second = _pack(section / "Pack B", 8, 7)
        edited = second / "hit_00.wav"
        payload = edited.read_bytes()
        edited.write_bytes(bytes([payload[0] ^ 1]) + payload[1:])
        items = _scan(engine, [first, second])

        assert engine._content_check(items) == "SAMPLED_MATCH"
        groups = engine.find_content_twin_groups(items)
        assert len(groups) == 1
        assert groups[0]["group_kind"] == "NEAR_DUPLICATE"
        assert groups[0]["confidence"] == "MEDIUM"
        assert groups[0]["content_check"] == "SAMPLED_MATCH"

    def test_content_twins_keep_verified_pair_with_edited_third_pack(self, engine, tmp_path, monkeypatch):
        section = tmp_path / "lib" / "s"
        first = _pack(section / "Pack A", 8, 7)
        twin = _pack(section / "Pack A copy", 8, 7)
        edited_pack = _pack(section / "Pack B", 8, 7)
        edited = edited_pack / "hit_00.wav"  # smallest file: outside the three-file sample
        payload = edited.read_bytes()
        edited.write_bytes(bytes([payload[0] ^ 1]) + payload[1:])
        items = _scan(engine, [first, twin, edited_pack])

        for order in (items, list(reversed(items)), [items[2], items[0], items[1]]):
            groups = engine.find_content_twin_groups(order)
            verified = [g for g in groups if g["group_kind"] == "IDENTICAL_CONTENT"]
            assert len(verified) == 1
            pair = verified[0]
            assert {str(i["path"]) for i in pair["items"]} == {str(first), str(twin)}
            assert pair["confidence"] == "HIGH" and pair["content_check"] == "MATCH"
            assert "Pack B" in pair["evidence"]  # the near-miss stays visible for review
            assert all(str(edited_pack) not in {str(i["path"]) for i in g["items"]}
                       for g in groups if g["content_check"] == "MATCH")
            # Consolidation keeps the exact pair as its own unambiguous group.
            kept = engine.consolidate_groups(groups)
            assert any({str(i["path"]) for i in g["items"]} == {str(first), str(twin)}
                       and g["content_check"] == "MATCH" for g in kept)

        # An unreadable member is never verified into a group.
        from audiotheca import dedupe as dedupe_mod

        real = dedupe_mod.content_identity

        def unreadable(path):
            if Path(path) == twin:
                raise OSError("permission denied")
            return real(path)

        monkeypatch.setattr(dedupe_mod, "content_identity", unreadable)
        groups = engine.find_content_twin_groups(items)
        assert not [g for g in groups if g["content_check"] == "MATCH"]

    def test_wrapper_layout_difference_still_matches(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        a = _pack(section / "Pack A", 6, 4)
        b = _pack(section / "Pack B", 6, 4, sub="Samples")
        (b / "readme.nfo").write_text("scene junk")
        items = _scan(engine, [a, b])
        groups = engine.find_content_twin_groups(items)
        assert len(groups) == 1
        assert "different folder layout" in groups[0]["evidence"]

    def test_keep_prefers_identified_descriptive_name(self, engine):
        items = [
            {"original_name": "x", "version_key": "", "company": None, "id_confidence": "UNKNOWN"},
            {"original_name": "Vendor Pack Deluxe", "version_key": "", "company": "Vendor", "id_confidence": "CONFIRMED"},
        ]
        assert engine._descriptive_keep(items)["original_name"] == "Vendor Pack Deluxe"


class TestNearDuplicates:
    def test_partial_copy_flagged_for_review(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        full = _pack(section / "Big Pack", 12, 9)
        half = _pack(section / "Big Pack copy", 12, 9, drop=6)
        groups = engine.find_near_duplicate_folders(_scan(engine, [full, half]))
        assert len(groups) == 1
        group = groups[0]
        assert group["group_kind"] == "PARTIAL_COPY"
        assert group["confidence"] == "MEDIUM"
        assert group["recommended_keep"]["path"] == full

    def test_unrelated_folders_not_paired(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        a = _pack(section / "A", 0, 1, extra=8)
        b = _pack(section / "B", 8, 2)
        assert engine.find_near_duplicate_folders(_scan(engine, [a, b])) == []


class TestNameGroupVerification:
    def test_partial_copy_with_same_name_is_not_auto_safe(self, engine, tmp_path):
        section = tmp_path / "lib" / "x"
        full = _pack(section / "Xfer Serum Presets", 12, 9)
        half = _pack(section / "Xfer Serum Presets (1)", 12, 9, drop=6)
        items = _scan(engine, [full, half], section="x")
        check = engine.manifest_check(items)
        assert check["relation"] == "SUBSET"
        assert "partial copy" in check["evidence"]

    def test_identical_copies_pass(self, engine, tmp_path):
        section = tmp_path / "lib" / "x"
        a = _pack(section / "Xfer Serum Presets", 6, 9)
        b = _pack(section / "Xfer Serum Presets (1)", 6, 9)
        assert engine.manifest_check(_scan(engine, [a, b], section="x"))["relation"] == "IDENTICAL"

    def test_missing_manifest_falls_back(self, engine):
        assert engine.manifest_check([{"manifest": {}}, {"manifest": {}}]) is None


class TestArchivePairs:
    def _zip(self, folder: Path, archive: Path, root: str) -> None:
        with zipfile.ZipFile(archive, "w") as handle:
            for file in sorted(folder.rglob("*")):
                if file.is_file():
                    handle.write(file, f"{root}/{file.relative_to(folder).as_posix()}")

    def test_listing_match_upgrades_pair(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        folder = _pack(section / "Albion One", 6, 5)
        archive = section / "Albion One.zip"
        self._zip(folder, archive, "Albion One")
        pairs = engine.find_cross_item_archive_pairs(_scan(engine, [folder, archive]))
        assert len(pairs) == 1
        assert pairs[0]["confidence"] == "HIGH"
        assert pairs[0]["content_check"] == "LISTING_MATCH"

    def test_listing_mismatch_drops_similar_name(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        one = _pack(section / "Albion One", 6, 5)
        two = _pack(section / "Albion One Legacy", 0, 6, extra=6)
        archive = section / "Albion One.zip"
        self._zip(one, archive, "Albion One")
        pairs = engine.find_cross_item_archive_pairs(_scan(engine, [two, archive]))
        assert [p["confidence"] for p in pairs] == ["LOW"]
        assert pairs[0]["content_check"] == "DIFFERS"

    def test_renamed_archive_matched_by_listing(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        folder = _pack(section / "Samples", 6, 5)
        archive = section / "Totally Different Name.zip"
        self._zip(folder, archive, "Wrapper")
        pairs = engine.find_cross_item_archive_pairs(_scan(engine, [folder, archive]))
        high = [p for p in pairs if p["confidence"] == "HIGH"]
        assert len(high) == 1
        assert high[0]["recommended_keep"]["path"] == folder

    def test_archive_manifest_cached(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        folder = _pack(section / "P", 3, 5)
        archive = section / "P.zip"
        self._zip(folder, archive, "P")
        item = _scan(engine, [archive])[0]
        first = engine._archive_manifest(item)
        assert any(key.startswith("archive-manifest::") for key in engine.scan_cache)
        assert engine._archive_manifest(item) == first


class TestConsolidation:
    def _group(self, kind, paths, confidence="HIGH", check="MATCH"):
        return {
            "dedup_key": f"{kind}|k",
            "group_kind": kind,
            "confidence": confidence,
            "content_check": check,
            "items": [{"path": Path(p)} for p in paths],
        }

    def test_same_pair_reported_once(self):
        groups = [
            self._group("RENAMED_COPY", ["a.zip", "b.zip"]),
            self._group("SIZE_BLOCKED", ["b.zip", "a.zip"]),
        ]
        out = DeduplicationEngine.consolidate_groups(groups)
        assert len(out) == 1
        assert out[0]["group_kind"] == "SIZE_BLOCKED"
        assert "renamed copy" in out[0]["evidence"]

    def test_stronger_evidence_wins(self):
        groups = [
            self._group("SAME_VERSION", ["a", "b"], confidence="MEDIUM", check="SKIPPED"),
            self._group("IDENTICAL_CONTENT", ["a", "b"]),
        ]
        out = DeduplicationEngine.consolidate_groups(groups)
        assert [g["group_kind"] for g in out] == ["IDENTICAL_CONTENT"]

    def test_pair_absorbed_by_larger_group(self):
        groups = [
            self._group("SAME_VERSION", ["a", "b"]),
            self._group("IDENTICAL_CONTENT", ["a", "b", "c"]),
        ]
        out = DeduplicationEngine.consolidate_groups(groups)
        assert len(out) == 1 and len(out[0]["items"]) == 3

    def test_weaker_superset_does_not_absorb(self):
        groups = [
            self._group("SAME_VERSION", ["a", "b"]),
            self._group("NEAR_DUPLICATE", ["a", "b", "c"], confidence="MEDIUM", check="NEAR_MATCH"),
        ]
        assert len(DeduplicationEngine.consolidate_groups(groups)) == 2


def test_size_blocking_skips_folders_and_unique_sizes(tmp_path):
    calls: list[str] = []

    def hasher(path):
        calls.append(str(path))
        return full_hash(path)

    payload = b"x" * 2_000_000
    a, b, c = tmp_path / "a.rar", tmp_path / "b.rar", tmp_path / "c.rar"
    a.write_bytes(payload)
    b.write_bytes(payload)
    c.write_bytes(payload + b"y")  # same log2 bucket, unique size
    folder = tmp_path / "dir"
    folder.mkdir()
    items = [
        {"path": a, "size": len(payload), "original_name": "a.rar", "version_key": "", "is_dir": False},
        {"path": b, "size": len(payload), "original_name": "b-longer.rar", "version_key": "", "is_dir": False},
        {"path": c, "size": len(payload) + 1, "original_name": "c.rar", "version_key": "", "is_dir": False},
        {"path": folder, "size": len(payload), "original_name": "dir", "version_key": "", "is_dir": True},
    ]
    groups = find_size_blocked_pairs(items, hash_fn=hasher)
    assert len(groups) == 1
    assert sorted(calls) == sorted([str(a), str(b)])
    assert groups[0]["recommended_keep"]["original_name"] == "b-longer.rar"


def test_full_run_reports_each_problem_once(tmp_path, monkeypatch):
    """End to end: the three audit scenarios through engine.run()."""
    import builtins

    lib = tmp_path / "lib"
    s = lib / "s"
    _pack(s / "Silent Thunder Drums", 10, 7)
    _pack(s / "STD_Collection_FINAL", 10, 7)
    _pack(lib / "x" / "Xfer Serum Presets", 12, 9)
    _pack(lib / "x" / "Xfer Serum Presets (1)", 12, 9, drop=6)
    blob = random.Random(1).randbytes(2_500_000)
    (s / "SomePack.zip").write_bytes(blob)
    (s / "SomePack-backup.zip").write_bytes(blob)

    monkeypatch.setattr(builtins, "input", lambda *_a: "")
    engine = DeduplicationEngine(lib, dry_run=True, max_workers=1)
    engine.run()

    by_names = {
        frozenset(item["original_name"] for item in group["items"]): group for group in engine.duplicate_groups
    }
    renamed = by_names[frozenset({"Silent Thunder Drums", "STD_Collection_FINAL"})]
    assert renamed["confidence"] == "HIGH" and renamed["content_check"] == "MATCH"

    partial = by_names[frozenset({"Xfer Serum Presets", "Xfer Serum Presets (1)"})]
    assert partial["confidence"] == "MEDIUM"
    assert partial["content_check"] == "SUBSET"

    zips = [g for g in engine.duplicate_groups if {i["original_name"] for i in g["items"]} == {"SomePack.zip", "SomePack-backup.zip"}]
    assert len(zips) == 1


class TestRepackedArchives:
    def _zip(self, folder: Path, archive: Path, *, compression: int, root: str = "Pack") -> None:
        with zipfile.ZipFile(archive, "w", compression=compression) as handle:
            for file in sorted(folder.iterdir()):
                handle.write(file, f"{root}/{file.name}")

    def test_same_pack_different_compression_grouped(self, engine, tmp_path):
        src = _pack(tmp_path / "src", 8, 11)
        section = tmp_path / "lib" / "s"
        section.mkdir(parents=True)
        stored = section / "Pack (stored).zip"
        deflated = section / "Pack.zip"
        self._zip(src, stored, compression=zipfile.ZIP_STORED)
        # Highly compressible padding file so deflate changes the archive size.
        (src / "pad.txt").write_bytes(b"a" * 300_000)
        self._zip(src, deflated, compression=zipfile.ZIP_DEFLATED, root="Other Root")
        with zipfile.ZipFile(stored, "a", compression=zipfile.ZIP_STORED) as handle:
            handle.write(src / "pad.txt", "Pack/pad.txt")
        items = _scan(engine, [stored, deflated])
        assert items[0]["size"] != items[1]["size"]
        groups = engine.find_repacked_archive_groups(items)
        assert len(groups) == 1
        group = groups[0]
        assert group["group_kind"] == "REPACKED_ARCHIVE"
        assert group["content_check"] == "LISTING_MATCH"  # never MATCH: no auto staging
        assert "same 9 files" in group["evidence"]

    def test_different_contents_not_grouped(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        section.mkdir(parents=True)
        self._zip(_pack(tmp_path / "a", 8, 1), section / "A.zip", compression=zipfile.ZIP_STORED)
        self._zip(_pack(tmp_path / "b", 8, 2, drop=1), section / "B.zip", compression=zipfile.ZIP_STORED)
        items = _scan(engine, [section / "A.zip", section / "B.zip"])
        assert engine.find_repacked_archive_groups(items) == []

    def test_byte_copies_left_to_size_block(self, engine, tmp_path):
        section = tmp_path / "lib" / "s"
        section.mkdir(parents=True)
        self._zip(_pack(tmp_path / "a", 8, 1), section / "A.zip", compression=zipfile.ZIP_STORED)
        (section / "A copy.zip").write_bytes((section / "A.zip").read_bytes())
        items = _scan(engine, [section / "A.zip", section / "A copy.zip"])
        assert engine.find_repacked_archive_groups(items) == []


def test_same_size_files_with_matching_samples_not_reported(tmp_path, monkeypatch):
    """The old renamed pass hashed three 4 KB samples; files that agree there
    but differ elsewhere were reported HIGH/MATCH. Now only a full hash counts."""
    import builtins

    lib = tmp_path / "lib"
    s = lib / "s"
    s.mkdir(parents=True)
    size = 3_000_000
    base = bytearray(random.Random(5).randbytes(size))
    other = bytearray(base)
    other[size // 4] ^= 0xFF  # outside head / middle / tail samples
    (s / "Alpha Pack.rar").write_bytes(bytes(base))
    (s / "Omega Bundle.rar").write_bytes(bytes(other))

    monkeypatch.setattr(builtins, "input", lambda *_a: "")
    engine = DeduplicationEngine(lib, dry_run=True, max_workers=1)
    assert engine.sparse_hash(s / "Alpha Pack.rar") == engine.sparse_hash(s / "Omega Bundle.rar")
    engine.run()
    assert engine.duplicate_groups == []
