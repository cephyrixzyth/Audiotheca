"""Repeat scans keep their findings, same-named sections in two scan roots stay apart, a stop
during a repeat scan still saves the cache, platform tags are whole words, and reference
folders match whole path components."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

from audiotheca import engine as engine_module
from audiotheca import incremental_scan
from audiotheca import scan as scan_module
from audiotheca.engine import DeduplicationEngine
from audiotheca.job_control import PhaseStopRequested
from audiotheca.scan_options import ScanOptions


@pytest.fixture
def reports(monkeypatch, tmp_path):
    target = tmp_path / "reports"
    monkeypatch.setattr(scan_module, "REPORT_DIR", target)
    monkeypatch.setattr(engine_module, "REPORT_DIR", target)
    monkeypatch.setattr("builtins.input", lambda *_args: "")
    return target


def _run(root: Path) -> DeduplicationEngine:
    engine = DeduplicationEngine(root, dry_run=True, max_workers=1)
    engine.run()
    return engine


def _library_with_archive_and_extracted_copy(tmp_path: Path) -> Path:
    library = tmp_path / "lib"
    pack = library / "a" / "Zorblax Wobble Synth"
    (pack / "Zorblax Wobble Synth").mkdir(parents=True)
    (pack / "readme.txt").write_text("hi")
    (pack / "Zorblax Wobble Synth" / "x.dll").write_text("hi")
    with zipfile.ZipFile(pack / "Zorblax Wobble Synth.zip", "w") as archive:
        archive.writestr("x.dll", "hi")
    return library


def test_repeat_scan_keeps_coexistence_findings(reports, tmp_path):
    library = _library_with_archive_and_extracted_copy(tmp_path)
    first = _run(library)
    assert first.coexistence_pairs, "the fixture should produce an archive + extracted finding"
    second = _run(library)
    assert second.stats.get("incremental_hits", 1), "the second run should reuse the section"
    assert len(second.coexistence_pairs) == len(first.coexistence_pairs)
    assert len(second.nested_issues) == len(first.nested_issues)
    # The rows kept for the next run never leak into the items themselves.
    for item in second.audit_rows:
        assert incremental_scan.SECTION_COEXISTENCE_KEY not in item
        assert incremental_scan.SECTION_TRUNCATIONS_KEY not in item


def test_stop_during_repeat_scan_saves_the_cache(reports, tmp_path):
    library = _library_with_archive_and_extracted_copy(tmp_path)
    _run(library)
    engine = DeduplicationEngine(library, dry_run=True, max_workers=1)

    def stop(*_args, **_kwargs):
        raise PhaseStopRequested("resolve_targets")

    engine._checkpoint = stop
    engine.run()  # must not raise while saving in the cleanup step
    saved = json.loads((reports / "scan_cache.json").read_text(encoding="utf-8"))
    assert isinstance(saved, dict) and saved
    assert not list(reports.glob("scan_cache.json.*.tmp"))


def test_save_cache_never_raises_and_keeps_the_old_file(reports, tmp_path):
    library = tmp_path / "lib"
    library.mkdir()
    engine = DeduplicationEngine(library, dry_run=True, max_workers=1)
    reports.mkdir(parents=True, exist_ok=True)
    cache_file = reports / "scan_cache.json"
    cache_file.write_text('{"kept": true}', encoding="utf-8")
    loop: dict = {}
    loop["self"] = loop  # cannot be written as JSON
    engine.scan_cache = loop
    engine._save_cache()
    assert json.loads(cache_file.read_text(encoding="utf-8")) == {"kept": True}
    assert not list(reports.glob("scan_cache.json.*.tmp"))


def test_same_named_sections_in_two_roots_do_not_mix(reports, monkeypatch, tmp_path):
    library, extra = tmp_path / "lib", tmp_path / "extra"
    for root, name in ((library, "Alpha Pack"), (extra, "Beta Pack")):
        pack = root / "Plugins" / name
        pack.mkdir(parents=True)
        (pack / "a.bin").write_bytes(b"x" * 10)
    monkeypatch.setattr(engine_module, "load_scan_options", lambda: ScanOptions(extra_scan_roots=[str(extra)]))
    counts = []
    for _ in range(3):
        engine = _run(library)
        counts.append(engine.stats["scanned"])
        assert not engine.coverage_gaps
    assert counts == [counts[0]] * 3, "every run should see the same items, not a growing pile"


def test_section_snapshots_from_before_this_format_are_rescanned(tmp_path):
    section = tmp_path / "Plugins"
    section.mkdir()
    (section / "a.bin").write_bytes(b"x")
    cache: dict = {}
    incremental_scan.update_section_cache(cache, section, [{"path": str(section / "a.bin")}])
    stored = incremental_scan.load_section_cache(cache)
    assert incremental_scan.cached_section_items(section, stored) is not None
    for entry in stored.values():
        entry.pop("format", None)
    assert incremental_scan.cached_section_items(section, stored) is None


def test_cached_section_items_are_copies(tmp_path):
    section = tmp_path / "Plugins"
    section.mkdir()
    (section / "a.bin").write_bytes(b"x")
    cache: dict = {}
    incremental_scan.update_section_cache(
        cache, section, [{"path": str(section / "a.bin")}],
        extra={incremental_scan.SECTION_WRAPPERS_KEY: [{"nested_path": str(section / "w")}]},
    )
    stored = incremental_scan.load_section_cache(cache)
    first = incremental_scan.cached_section_items(section, stored)
    first[0]["changed"] = True
    assert "changed" not in incremental_scan.cached_section_items(section, stored)[0]
    assert incremental_scan.cached_section_extra(section, stored, incremental_scan.SECTION_WRAPPERS_KEY) == [
        {"nested_path": str(section / "w")}
    ]


@pytest.mark.parametrize(
    ("name", "kept"),
    [
        ("MACHINE Drums Vol 2", "machine"),
        ("MACRO Synth", "macro"),
        ("TWiNS Pack", "twins"),
    ],
)
def test_platform_tags_do_not_eat_parts_of_words(tmp_path, name, kept):
    engine = DeduplicationEngine(tmp_path, dry_run=True, max_workers=1)
    _version, base, _tail = engine.get_version_and_base(name)
    assert kept in base.lower().replace(" ", "")


@pytest.mark.parametrize("name", ["Product.v2.0.MacOSX", "Product.v2.0.WiN", "Product v2.0 MAC", "Productx64 v2.0"])
def test_platform_tags_are_removed_from_the_product_name(tmp_path, name):
    engine = DeduplicationEngine(tmp_path, dry_run=True, max_workers=1)
    assert engine.get_version_and_base(name)[1] == engine.get_version_and_base("Product v2.0")[1]


def test_reference_folder_does_not_claim_a_sibling_with_the_same_prefix(tmp_path, monkeypatch):
    engine = DeduplicationEngine(tmp_path, dry_run=True, max_workers=1)
    monkeypatch.setattr(engine, "build_dedup_key", lambda item: "same")
    monkeypatch.setattr(
        engine, "assess_duplicate_group",
        lambda items: {"confidence": "HIGH", "name_similarity": 1.0, "same_version": True, "size_ratio": 1.0},
    )
    items = [
        {"path": "/lib/ref/Pack", "name": "Pack", "version_key": (1,), "size": 10},
        {"path": "/lib/ref-old/Pack", "name": "Pack", "version_key": (1,), "size": 10},
    ]
    groups = engine.find_reference_extra_groups(items, ["/lib/ref"])
    assert len(groups) == 1, "the copy in ref-old is an extra, not part of the reference"
    assert groups[0]["recommended_keep"]["path"] == "/lib/ref/Pack"
