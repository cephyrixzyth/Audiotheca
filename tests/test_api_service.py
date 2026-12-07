"""Tests for api.service startup guards."""

from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest

from api import service as api_service


def test_bundled_api_version_comes_from_the_package(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert api_service._product_version() == api_service.API_VERSION
    (tmp_path / "product-version.txt").write_text("9.8.7", encoding="utf-8")
    assert api_service._product_version() == "9.8.7"


def test_startup_checks_writable_report_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    report_path = tmp_path / "reports"
    monkeypatch.setattr(api_service, "report_dir", lambda: report_path)
    monkeypatch.setattr(api_service, "REPORT_DIR", report_path)

    result = api_service.startup_checks()

    assert result["ok"] is True
    assert report_path.is_dir()
    assert api_service.service_state.started_at > 0


def test_cleanup_stale_job_artifacts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    report_path = tmp_path / "reports"
    report_path.mkdir()
    stale = report_path / ".progress_old.jsonl"
    stale.write_text("{}", encoding="utf-8")
    old = time.time() - api_service.STALE_PROGRESS_AGE_S - 60
    import os

    os.utime(stale, (old, old))

    monkeypatch.setattr(api_service, "report_dir", lambda: report_path)
    removed = api_service._cleanup_stale_job_artifacts(report_path)

    assert removed == 1
    assert not stale.exists()


def test_detect_orphan_artifacts(tmp_path: Path) -> None:
    report_path = tmp_path / "reports"
    report_path.mkdir()
    (report_path / ".progress_abc12345.jsonl").write_text("{}", encoding="utf-8")

    warnings = api_service._detect_orphan_artifacts(report_path)

    assert len(warnings) == 1
    assert "abc12345" in warnings[0]


def test_health_payload_includes_uptime() -> None:
    api_service.service_state.started_at = time.time() - 10
    api_service.service_state.startup_warnings = []

    payload = api_service.health_payload()

    assert payload["status"] == "ok"
    assert payload["uptime_s"] >= 9


def test_startup_skips_unc_root_exists_check(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    nas = Path(r"\\192.168.1.1\share\audio")
    monkeypatch.setattr(
        "api.security.library_roots",
        lambda: [nas],
    )
    warnings = api_service._verify_library_root()
    assert any("Network library root" in w for w in warnings)


def test_health_payload_degraded_when_warnings() -> None:
    api_service.service_state.started_at = time.time()
    api_service.service_state.startup_warnings = ["Report directory not writable"]

    payload = api_service.health_payload()

    assert payload["status"] == "degraded"
    assert payload["warnings"]


def test_read_log_tail_helper() -> None:
    from api.job_runner import _read_log_tail

    assert _read_log_tail(Path("/nonexistent/log")) == ""


def test_format_exit_code_windows_kill() -> None:
    from api.job_runner import _format_exit_code

    assert _format_exit_code(4294967295) == "terminated unexpectedly"
    assert _format_exit_code(-1) == "terminated unexpectedly"
    assert _format_exit_code(1) == "1"


def test_startup_and_health_survive_unwritable_engine_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Appdata with a root-owned report folder must not stop the API from starting (Unraid 1.1.1)."""
    from api import engine_lock

    report_path = tmp_path / "reports"
    monkeypatch.setattr(api_service, "report_dir", lambda: report_path)
    monkeypatch.setattr(api_service, "REPORT_DIR", report_path)

    def denied(*_args, **_kwargs):
        raise PermissionError(13, "Permission denied", str(report_path / ".engine_active.json.mutex"))

    monkeypatch.setattr(engine_lock, "startup_reconcile", denied)
    monkeypatch.setattr(engine_lock, "active_engine", denied)

    result = api_service.startup_checks()
    assert any("Engine lock check failed" in w for w in result["warnings"])

    payload = api_service.health_payload()
    assert payload["status"] == "degraded"
    assert payload["active_engine"] is None
