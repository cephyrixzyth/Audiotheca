"""The scan cache follows vendor rule changes and explicit invalidation, and
survives option changes that do not affect results."""

from __future__ import annotations

import builtins
import json
import logging
import re
from pathlib import Path
from types import SimpleNamespace

from audiotheca import incremental_scan, scan as scan_module
from audiotheca.vendor_overrides import UserVendor
from main import DeduplicationEngine
from scan_options import ScanOptions


def _routes(*keywords: str):
    return [("Vendor", re.compile(r"\b" + kw + r"\b"), True) for kw in keywords]


def test_section_cache_misses_when_vendor_rules_change(tmp_path):
    section = tmp_path / "a"
    (section / "Pack").mkdir(parents=True)
    cache: dict = {}
    old_rules = incremental_scan.rules_signature(_routes("alpha"))
    incremental_scan.update_section_cache(cache, section, [{"path": str(section / "Pack")}], rules=old_rules)
    assert incremental_scan.cached_section_items(section, cache["sections"], rules=old_rules)
    new_rules = incremental_scan.rules_signature(_routes("alpha", "beta"))
    assert new_rules != old_rules
    assert incremental_scan.cached_section_items(section, cache["sections"], rules=new_rules) is None
    # Entries written before rules were recorded are re-scanned once.
    del cache["sections"][str(section.resolve())]["rules"]
    assert incremental_scan.cached_section_items(section, cache["sections"], rules=old_rules) is None


def test_invalidate_sections_drops_containing_and_nested_sections(tmp_path):
    cache = {"sections": {str(tmp_path / name): {"signature": "x", "items": []}
                          for name in ("a", "b", "a/sub")}}
    dropped = incremental_scan.invalidate_sections(cache, tmp_path / "a" / "Vendor" / "Pack")
    assert dropped == [str(tmp_path / "a")]
    dropped = incremental_scan.invalidate_sections(cache, tmp_path / "a")
    assert dropped == [str(tmp_path / "a/sub")]
    assert list(cache["sections"]) == [str(tmp_path / "b")]


def test_engine_invalidation_clears_nested_items_and_sections(tmp_path):
    pack = tmp_path / "a" / "Vendor"
    scan_cache = {
        str(pack): {"info": {}},
        str(pack / "Product"): {"info": {}},
        str(tmp_path / "a" / "VendorTwo"): {"info": {}},
        "sections": {str(tmp_path / "a"): {"signature": "x", "items": []}},
    }
    fake = SimpleNamespace(scan_cache=scan_cache, logger=logging.getLogger("test"),
                           scan_options=ScanOptions(invalidate_cache_paths=[str(pack)]))
    DeduplicationEngine._invalidate_cache_paths(fake)
    assert set(scan_cache) == {str(tmp_path / "a" / "VendorTwo"), "sections"}
    assert scan_cache["sections"] == {}


def test_operational_options_keep_the_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(scan_module, "REPORT_DIR", tmp_path)
    stored = ScanOptions(verbose_log=True, io_throttle_ms=50, invalidate_cache_paths=["/x"]).to_dict()
    (tmp_path / "scan_cache.json").write_text(json.dumps(
        {"engine": scan_module.CACHE_SCHEMA, "options": stored, "items": {"/lib/a": {"info": {}}}}))
    loader = SimpleNamespace(scan_options=ScanOptions(max_workers=2, target_paths=["/lib/a"]))
    assert scan_module.ScanMixin._load_cache(loader) == {"/lib/a": {"info": {}}}
    # Options that change results still start fresh.
    loader = SimpleNamespace(scan_options=ScanOptions(skip_phases={"archive_peek"}))
    assert scan_module.ScanMixin._load_cache(loader) == {}


def test_incremental_rescan_applies_a_new_vendor_rule(tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    pack = lib / "a" / "Zorblax Wobble Synth"
    pack.mkdir(parents=True)
    (pack / "readme.txt").write_text("hi")
    monkeypatch.setattr(scan_module, "REPORT_DIR", tmp_path / "reports")
    monkeypatch.setattr(builtins, "input", lambda *_a: "")
    vendors: list[UserVendor] = []
    monkeypatch.setattr("audiotheca.vendor_overrides.load_user_vendors", lambda: list(vendors))

    def vendor_of_pack() -> str:
        engine = DeduplicationEngine(lib, dry_run=True, max_workers=1)
        engine.run()
        return next(row["vendor"] for row in engine.audit_rows if row["item_name"] == pack.name)

    assert vendor_of_pack() == "UNKNOWN"
    vendors.append(UserVendor(company="Zorblax Audio", keywords=["zorblax"]))
    assert vendor_of_pack() == "Zorblax Audio"
