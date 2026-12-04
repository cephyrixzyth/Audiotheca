"""CRC-DIAG: structural integrity checks for archives before processing."""

from __future__ import annotations

import gzip
import struct
import subprocess
import tarfile
import zlib
import zipfile
from pathlib import Path
from typing import Any

MAX_ZIP_ARCHIVE_BYTES = 512 * 1024 * 1024
MAX_ZIP_ENTRIES = 10_000
MAX_ZIP_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024
ZIP_READ_CHUNK_BYTES = 64 * 1024


def diagnose_zip(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"path": str(path), "format": "zip", "ok": False, "issues": ["not_found"]}
    issues: list[str] = []
    try:
        if path.stat().st_size > MAX_ZIP_ARCHIVE_BYTES:
            return {
                "path": str(path),
                "format": "zip",
                "ok": False,
                "issues": ["archive_size_limit_exceeded"],
            }
        with zipfile.ZipFile(path) as zf:
            entries = zf.infolist()
            if len(entries) > MAX_ZIP_ENTRIES:
                issues.append("entry_count_limit_exceeded")
            elif not entries:
                issues.append("empty_archive")
            elif sum(info.file_size for info in entries) > MAX_ZIP_UNCOMPRESSED_BYTES:
                issues.append("uncompressed_size_limit_exceeded")
            else:
                bytes_checked = 0
                for info in entries:
                    if info.is_dir():
                        continue
                    with zf.open(info) as member:
                        while True:
                            remaining = MAX_ZIP_UNCOMPRESSED_BYTES - bytes_checked
                            chunk = member.read(min(ZIP_READ_CHUNK_BYTES, remaining + 1))
                            if not chunk:
                                break
                            bytes_checked += len(chunk)
                            if bytes_checked > MAX_ZIP_UNCOMPRESSED_BYTES:
                                issues.append("uncompressed_size_limit_exceeded")
                                break
                    if issues:
                        break
    except zipfile.BadZipFile as exc:
        message = str(exc)
        if "Bad CRC-32 for file " in message:
            issues.append(f"crc_failed:{message.split('Bad CRC-32 for file ', 1)[1]}")
        else:
            issues.append("bad_zip_structure")
    except (EOFError, RuntimeError, zlib.error) as exc:
        issues.append(f"zip_read_failed:{exc}")
    except OSError as exc:
        issues.append(str(exc))
    return {"path": str(path), "format": "zip", "ok": not issues, "issues": issues}


def diagnose_rar_header(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"path": str(path), "format": "rar", "ok": False, "issues": ["not_found"]}
    issues: list[str] = []
    try:
        header = path.read_bytes()[:16]
    except OSError as exc:
        return {"path": str(path), "format": "rar", "ok": False, "issues": [str(exc)]}
    # RAR 4: "Rar!\x1a\x07\x00"; RAR 5: "Rar!\x1a\x07\x01\x00".
    if not header.startswith(b"Rar!"):
        issues.append("missing_rar_signature")
    elif header[4:6] != b"\x1a\x07" or header[6:7] not in (b"\x00", b"\x01"):
        issues.append("unexpected_rar_marker")
    return {"path": str(path), "format": "rar", "ok": not issues, "issues": issues}


SEVEN_ZIP_SIGNATURE = b"7z\xbc\xaf\x27\x1c"
SEVEN_ZIP_TEST_TIMEOUT_S = 15 * 60


def diagnose_tar(path: Path) -> dict[str, Any]:
    """Read every member of a (possibly compressed) tar; gzip/bz2/xz CRCs are checked at EOF."""
    fmt = "tar"
    if not path.is_file():
        return {"path": str(path), "format": fmt, "ok": False, "issues": ["not_found"]}
    issues: list[str] = []
    try:
        if path.stat().st_size > MAX_ZIP_ARCHIVE_BYTES:
            return {"path": str(path), "format": fmt, "ok": False, "issues": ["archive_size_limit_exceeded"]}
        with tarfile.open(path, "r:*") as tf:
            members = 0
            bytes_checked = 0
            for member in tf:
                members += 1
                if members > MAX_ZIP_ENTRIES:
                    issues.append("entry_count_limit_exceeded")
                    break
                if not member.isfile():
                    continue
                handle = tf.extractfile(member)
                if handle is None:
                    continue
                with handle:
                    while chunk := handle.read(ZIP_READ_CHUNK_BYTES):
                        bytes_checked += len(chunk)
                        if bytes_checked > MAX_ZIP_UNCOMPRESSED_BYTES:
                            issues.append("uncompressed_size_limit_exceeded")
                            break
                if issues:
                    break
            if not issues:
                # Drain the rest of the compressed stream so its CRC is verified.
                fileobj = getattr(tf, "fileobj", None)
                while fileobj is not None and fileobj.read(ZIP_READ_CHUNK_BYTES):
                    pass
            if members == 0 and not issues:
                issues.append("empty_archive")
    except (tarfile.TarError, EOFError, zlib.error, OSError, ValueError) as exc:
        issues.append(f"tar_read_failed:{exc}")
    return {"path": str(path), "format": fmt, "ok": not issues, "issues": issues}


def diagnose_gzip(path: Path) -> dict[str, Any]:
    """Decompress a plain .gz to the end; gzip verifies its CRC-32 and length there."""
    if not path.is_file():
        return {"path": str(path), "format": "gz", "ok": False, "issues": ["not_found"]}
    issues: list[str] = []
    try:
        with gzip.open(path, "rb") as handle:
            total = 0
            while chunk := handle.read(ZIP_READ_CHUNK_BYTES):
                total += len(chunk)
                if total > MAX_ZIP_UNCOMPRESSED_BYTES:
                    issues.append("uncompressed_size_limit_exceeded")
                    break
    except (gzip.BadGzipFile, EOFError, zlib.error, OSError) as exc:
        issues.append(f"gzip_read_failed:{exc}")
    return {"path": str(path), "format": "gz", "ok": not issues, "issues": issues}


def diagnose_7z(path: Path, seven_zip: Path | None = None) -> dict[str, Any]:
    """Run 7-Zip's own integrity test when available, otherwise check the signature only."""
    if not path.is_file():
        return {"path": str(path), "format": "7z", "ok": False, "issues": ["not_found"]}
    try:
        with path.open("rb") as handle:
            header = handle.read(len(SEVEN_ZIP_SIGNATURE))
    except OSError as exc:
        return {"path": str(path), "format": "7z", "ok": False, "issues": [str(exc)]}
    if header != SEVEN_ZIP_SIGNATURE:
        return {"path": str(path), "format": "7z", "ok": False, "issues": ["missing_7z_signature"]}
    if seven_zip is None:
        try:
            from archive_peek import find_7z

            seven_zip = find_7z()
        except Exception:  # noqa: BLE001 - 7-Zip lookup is best effort
            seven_zip = None
    if seven_zip is None:
        return {
            "path": str(path),
            "format": "7z",
            "ok": None,
            "issues": [],
            "note": "Signature only: install 7-Zip to test the archive contents",
        }
    try:
        proc = subprocess.run(
            [str(seven_zip), "t", "-bd", "-p", "-y", str(path)],
            capture_output=True,
            text=True,
            timeout=SEVEN_ZIP_TEST_TIMEOUT_S,
            stdin=subprocess.DEVNULL,
        )
    except subprocess.TimeoutExpired:
        return {"path": str(path), "format": "7z", "ok": None, "issues": ["test_timed_out"]}
    except OSError as exc:
        return {"path": str(path), "format": "7z", "ok": None, "issues": [f"7z_failed_to_run:{exc}"]}
    if proc.returncode == 0:
        return {"path": str(path), "format": "7z", "ok": True, "issues": []}
    detail = (proc.stderr or proc.stdout or "").strip().splitlines()
    return {
        "path": str(path),
        "format": "7z",
        "ok": False,
        "issues": ["7z_test_failed"],
        "detail": detail[-1] if detail else f"exit code {proc.returncode}",
    }


def diagnose_archive(path: Path) -> dict[str, Any]:
    name = path.name.lower()
    ext = path.suffix.lower()
    if ext == ".zip":
        return diagnose_zip(path)
    if ext == ".rar":
        return diagnose_rar_header(path)
    if ext == ".7z":
        return diagnose_7z(path)
    if ext in {".tar", ".tgz", ".tbz2", ".txz"} or name.endswith((".tar.gz", ".tar.bz2", ".tar.xz")):
        return diagnose_tar(path)
    if ext == ".gz":
        return diagnose_gzip(path)
    return {"path": str(path), "format": "unknown", "ok": False, "issues": ["unsupported_format"]}
