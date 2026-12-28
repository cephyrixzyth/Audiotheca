from __future__ import annotations

import sqlite3

import pytest

from api import report_loader
from audiotheca import job_store


@pytest.fixture(autouse=True)
def legacy_reports(tmp_path, monkeypatch):
    """Exercise the v9 report format independently of any installed library or job database."""
    monkeypatch.setattr(report_loader, "REPORT_DIR", tmp_path)
    monkeypatch.setattr(job_store, "DB_PATH", tmp_path / "jobs.sqlite3")
    for stamp in ("20260610_1800", "20260611_0208"):
        (tmp_path / f"Run_Summary_{stamp}.txt").write_text(
            f"Engine version: 9.3.0\nRun: {stamp}\nDRY_RUN: true\n"
            "Scanned: 42 (cache hits: 7, failures: 1)\nInvestigation: 3\n"
            "_unknown_vendor: 2\n_ambiguous_product: 1\n",
            encoding="utf-8",
        )
    (tmp_path / "Investigation_Breakdown_20260611_0208.csv").write_text(
        "Section,Item Name,Current Path,Investigation Bucket,Reason\n"
        "a,Kit,/a/Kit,_unknown_vendor,no_vendor_match\n"
        "b,Strings,/b/Strings,_ambiguous_product,multiple_products\n"
        "b,Keys,/b/Keys,_unknown_vendor,no_vendor_match\n", encoding="utf-8")
    (tmp_path / "Duplicate_Review_20260611_0208.csv").write_text(
        "Dedup Key,Confidence,Index,Item Name,Full Path\n"
        "synth,HIGH,1,Synth,/a/Synth\nsynth,HIGH,2,Synth Copy,/b/Synth Copy\n"
        "drums,MEDIUM,1,Drums,/a/Drums\ndrums,MEDIUM,2,Drums 2,/b/Drums 2\n",
        encoding="utf-8",
    )


def test_job_store_closes_handles_after_commit_and_rollback():
    with job_store._connect() as first:
        first.execute("CREATE TABLE sample (n INTEGER)")
        first.execute("INSERT INTO sample VALUES (1)")
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        first.execute("SELECT 1")
    with pytest.raises(RuntimeError):
        with job_store._connect() as second:
            second.execute("INSERT INTO sample VALUES (2)")
            raise RuntimeError("interrupted import")
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        second.execute("SELECT 1")
    with job_store._connect() as third:
        assert [row["n"] for row in third.execute("SELECT n FROM sample")] == [1]


def test_discover_runs_finds_latest():
    runs = report_loader.discover_runs()
    assert [run.stamp for run in runs] == ["20260611_0208", "20260610_1800"]


def test_load_run_summary_20260611():
    summary = report_loader.load_run_summary("20260611_0208")
    assert summary.engine_version == "9.3.0"
    assert summary.dry_run is True
    assert (summary.scanned, summary.cache_hits, summary.scan_failures) == (42, 7, 1)
    assert summary.investigation == 3
    assert summary.investigation_buckets == {"_unknown_vendor": 2, "_ambiguous_product": 1}


def test_load_investigation_filter():
    items, total = report_loader.load_investigation(
        "20260611_0208", bucket="_unknown_vendor", limit=10
    )
    assert total == 2
    assert [item.item_name for item in items] == ["Kit", "Keys"]
    assert all(item.investigation_bucket == "_unknown_vendor" for item in items)


def test_load_duplicates_groups():
    groups, total = report_loader.load_duplicates("20260611_0208", confidence="HIGH", limit=5)
    assert total == len(groups) == 1
    assert groups[0].dedup_key == "synth"
    for group in groups:
        assert group.confidence == "HIGH"
        assert len(group.members) >= 2
