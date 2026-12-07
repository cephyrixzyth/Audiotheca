"""Release gate: every required desktop asset, built from the candidate commit, before publishing."""

from __future__ import annotations

import json
import sys
import tomllib
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import release_assets as ra  # noqa: E402

VERSION = "1.2.0"
SHA = "a" * 40


def test_checked_in_release_versions_and_npm_manifest_agree():
    from api.service import API_VERSION, UI_VERSION

    ui = ROOT / "ui"
    manifest = json.loads((ui / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((ui / "package-lock.json").read_text(encoding="utf-8"))
    tauri = json.loads((ui / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    cargo = tomllib.loads((ui / "src-tauri/Cargo.toml").read_text(encoding="utf-8"))
    version = tauri["version"]
    assert version == API_VERSION == UI_VERSION == cargo["package"]["version"]
    assert version == manifest["version"] == lock["version"] == lock["packages"][""]["version"]
    for group in ("dependencies", "devDependencies", "optionalDependencies"):
        assert manifest.get(group, {}) == lock["packages"][""].get(group, {})


def _bundle(folder: Path, platform: str) -> Path:
    """Fake tauri bundle output (nested like target/<triple>/release/bundle/<kind>/...)."""
    for name in ra.expected_assets(VERSION)[platform]:
        if name.endswith(".zip"):
            continue
        target = folder / "bundle" / name.rsplit(".", 1)[-1] / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(f"{platform}:{name}".encode())
    (folder / "bundle" / "macos").mkdir(parents=True, exist_ok=True)
    (folder / "bundle" / "macos" / "Audiotheca.app.tar.gz").write_bytes(b"extra, not required")
    return folder


def _portable(folder: Path) -> Path:
    path = folder / f"Audiotheca-Portable-{VERSION}-win64.zip"
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name in ra.PORTABLE_REQUIRED:
            archive.writestr(f"Audiotheca-Portable/{name}", b"x")
    return path


def _collect_all(tmp_path: Path, *, skip: str | None = None, sha: str = SHA) -> Path:
    out = tmp_path / "artifacts"
    for platform in ra.expected_assets(VERSION):
        if platform == skip:
            continue
        src = _bundle(tmp_path / "build" / platform, platform)
        if platform == "windows-x64":
            _portable(src / "portable")
        ra.collect(platform, VERSION, src, out / platform, sha)
    return out


def test_expected_assets_cover_every_promised_platform():
    assets = ra.expected_assets(VERSION)
    assert set(assets) == {"windows-x64", "macos-aarch64", "macos-x64", "linux-x64"}
    assert f"Audiotheca-Portable-{VERSION}-win64.zip" in assets["windows-x64"]
    assert f"Audiotheca_{VERSION}_x64.dmg" in assets["macos-x64"]


def test_complete_candidate_verifies_and_writes_checksums(tmp_path):
    out = _collect_all(tmp_path)
    publish = tmp_path / "publish"
    files = ra.verify(VERSION, SHA, out, publish)
    names = sorted(p.name for p in files)
    expected = sorted(n for group in ra.expected_assets(VERSION).values() for n in group)
    assert names == expected + ["SHA256SUMS.txt"]
    sums = (publish / "SHA256SUMS.txt").read_text().splitlines()
    assert len(sums) == len(expected)


def test_missing_platform_blocks_publication(tmp_path):
    out = _collect_all(tmp_path, skip="macos-x64")
    with pytest.raises(ra.ReleaseGateError, match="macos-x64"):
        ra.verify(VERSION, SHA, out, tmp_path / "publish")
    assert not (tmp_path / "publish").exists()


def test_missing_asset_fails_at_collection(tmp_path):
    src = _bundle(tmp_path / "build", "linux-x64")
    next(src.rglob("*.deb")).unlink()
    with pytest.raises(ra.ReleaseGateError, match="amd64.deb"):
        ra.collect("linux-x64", VERSION, src, tmp_path / "out", SHA)


def test_wrong_source_or_tampered_asset_blocks_publication(tmp_path):
    out = _collect_all(tmp_path, sha="b" * 40)
    with pytest.raises(ra.ReleaseGateError, match="source"):
        ra.verify(VERSION, SHA, out, tmp_path / "p1")
    out = _collect_all(tmp_path / "again")
    victim = next((out / "linux-x64").glob("*.AppImage"))
    victim.write_bytes(b"tampered")
    with pytest.raises(ra.ReleaseGateError, match="checksum"):
        ra.verify(VERSION, SHA, out, tmp_path / "p2")


def test_portable_zip_must_contain_the_app_and_sidecars(tmp_path):
    good = _portable(tmp_path / "good")
    ra.validate_portable(good)
    bad = tmp_path / "bad" / good.name
    bad.parent.mkdir()
    with zipfile.ZipFile(bad, "w") as archive:
        archive.writestr("Audiotheca-Portable/Audiotheca.exe", b"x")
    with pytest.raises(ra.ReleaseGateError, match="api-server.exe"):
        ra.validate_portable(bad)


def test_release_notes_come_from_the_changelog(tmp_path):
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text("# Changelog\n\n## v1.2.0 (2026-12-01)\n\n- Fixed things\n\n## v1.1.0\n\n- Old\n")
    notes = ra.release_notes(VERSION, changelog)
    assert "Fixed things" in notes and "Old" not in notes
    with pytest.raises(ra.ReleaseGateError):
        ra.release_notes("9.9.9", changelog)


def test_manifest_records_platform_and_source(tmp_path):
    out = _collect_all(tmp_path)
    manifest = json.loads((out / "linux-x64" / "manifest-linux-x64.json").read_text())
    assert manifest["source_sha"] == SHA and manifest["version"] == VERSION
