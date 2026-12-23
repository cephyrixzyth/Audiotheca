"""Archive integrity checks, S3 paging and the incremental scan signature."""

from __future__ import annotations

import gzip
import io
import sys
import tarfile
import types
from pathlib import Path

from audiotheca import archive_crc
from audiotheca import incremental_scan


def test_rar4_and_rar5_signatures_are_valid(tmp_path):
    for name, header in (("v4.rar", b"Rar!\x1a\x07\x00"), ("v5.rar", b"Rar!\x1a\x07\x01\x00")):
        path = tmp_path / name
        path.write_bytes(header + b"\x00" * 32)
        result = archive_crc.diagnose_archive(path)
        assert result["ok"] is True, result
    bad = tmp_path / "bad.rar"
    bad.write_bytes(b"Rar!\x00\x00\x00" + b"\x00" * 32)
    assert archive_crc.diagnose_archive(bad)["issues"] == ["unexpected_rar_marker"]


def _tar_gz(path: Path) -> None:
    with tarfile.open(path, "w:gz") as tf:
        data = b"x" * 5000
        info = tarfile.TarInfo("pack/kick.wav")
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))


def test_tar_gz_is_read_through(tmp_path):
    good = tmp_path / "pack.tar.gz"
    _tar_gz(good)
    assert archive_crc.diagnose_archive(good)["ok"] is True

    corrupt = tmp_path / "corrupt.tar.gz"
    raw = bytearray(good.read_bytes())
    raw[-6] ^= 0xFF  # damage the gzip CRC trailer
    corrupt.write_bytes(bytes(raw))
    result = archive_crc.diagnose_archive(corrupt)
    assert result["ok"] is False, result

    garbage = tmp_path / "garbage.tar"
    garbage.write_bytes(b"not a tar archive at all")
    assert archive_crc.diagnose_archive(garbage)["ok"] is False


def test_plain_gzip_crc_is_checked(tmp_path):
    good = tmp_path / "notes.txt.gz"
    good.write_bytes(gzip.compress(b"hello" * 100))
    assert archive_crc.diagnose_archive(good)["ok"] is True
    bad = tmp_path / "bad.gz"
    raw = bytearray(good.read_bytes())
    raw[-8] ^= 0xFF
    bad.write_bytes(bytes(raw))
    assert archive_crc.diagnose_archive(bad)["ok"] is False


def test_7z_without_signature_fails_and_without_7zip_is_not_claimed_ok(tmp_path, monkeypatch):
    fake = tmp_path / "fake.7z"
    fake.write_bytes(b"PK\x03\x04 not seven zip")
    assert archive_crc.diagnose_archive(fake)["issues"] == ["missing_7z_signature"]

    real_header = tmp_path / "pack.7z"
    real_header.write_bytes(archive_crc.SEVEN_ZIP_SIGNATURE + b"\x00" * 32)
    from audiotheca import archive_peek
    monkeypatch.setattr(archive_peek, "find_7z", lambda: None)
    result = archive_crc.diagnose_archive(real_header)
    assert result["ok"] is None
    assert "7-Zip" in result["note"]


def test_s3_index_follows_continuation_tokens(monkeypatch):
    pages = [
        {"Contents": [{"Key": f"a{i}"} for i in range(1000)], "IsTruncated": True, "NextContinuationToken": "t1"},
        {"Contents": [{"Key": f"b{i}"} for i in range(500)], "IsTruncated": False},
    ]
    calls = []

    class Client:
        def list_objects_v2(self, **kwargs):
            calls.append(kwargs)
            return pages[len(calls) - 1]

    fake_boto3 = types.SimpleNamespace(client=lambda *a, **k: Client())
    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)
    from audiotheca import s3_conn
    result = s3_conn.connect_bucket(endpoint="http://s3.local", bucket="lib")
    assert result["objects_indexed"] == 1500
    assert result["truncated"] is False
    assert calls[1]["ContinuationToken"] == "t1"


def test_section_signature_ignores_inode_numbers(tmp_path, monkeypatch):
    section = tmp_path / "Synths"
    (section / "Vendor").mkdir(parents=True)
    (section / "Vendor" / "setup.exe").write_bytes(b"MZ")
    first = incremental_scan.tree_signature(section)

    real_lstat = Path.lstat

    def reissued(self):
        info = real_lstat(self)
        fields = {name: getattr(info, name) for name in dir(info) if name.startswith("st_")}
        fields["st_ino"] = info.st_ino + 1000  # as FUSE/SMB do after a remount
        return types.SimpleNamespace(**fields)

    monkeypatch.setattr(Path, "lstat", reissued)
    assert incremental_scan.tree_signature(section) == first


def test_cached_section_items_reuses_a_given_signature(tmp_path, monkeypatch):
    section = tmp_path / "Samples"
    section.mkdir()
    cache: dict = {}
    incremental_scan.update_section_cache(cache, section, [{"path": str(section / "a"), "name": "a"}])
    signature = incremental_scan.tree_signature(section)
    walks = []
    monkeypatch.setattr(incremental_scan, "tree_signature", lambda root: walks.append(root) or signature)
    items = incremental_scan.cached_section_items(section, cache["sections"], signature=signature)
    assert items and walks == []
