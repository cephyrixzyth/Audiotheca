"""Copy-on-write (reflink) dedupe — clone a keeper over a verified duplicate.

A reflink clone shares data blocks with its source like a hardlink saves
space, but each path stays its own file: editing, shredding or truncating one
copy never changes the other. That removes the whole class of shared-inode
bugs that hardlink dedupe invites, so reflinks are the default dedupe method
and hardlinks are an explicit opt-in.

Supported filesystems:
  * Linux — btrfs, XFS (reflink=1), bcachefs, OCFS2 via the FICLONE ioctl
  * macOS — APFS via clonefile(2)
  * Windows — ReFS / Dev Drive via FSCTL_DUPLICATE_EXTENTS_TO_FILE

Everything else (NTFS, ext4, ZFS without block cloning, SMB shares that do not
pass server-side clone through) reports ``supported=False`` and nothing is
changed.

CLI (used by generated space-recovery scripts):
  python -m audiotheca.reflink --keeper K --duplicate D --sha256 HEX
  python -m audiotheca.reflink --probe DIR
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.util
import errno
import hashlib
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

FICLONE = 0x40049409  # _IOW(0x94, 9, int)
_HASH_CHUNK = 1024 * 1024


class ReflinkUnsupported(OSError):
    """The filesystem (or platform) cannot make copy-on-write clones."""


def _clone_linux(src: Path, dst: Path) -> None:
    import fcntl

    with open(src, "rb") as source, open(dst, "wb") as target:
        try:
            fcntl.ioctl(target.fileno(), FICLONE, source.fileno())
        except OSError as exc:
            if exc.errno in {errno.EOPNOTSUPP, errno.ENOTTY, errno.EINVAL, errno.EXDEV, errno.ENOSYS}:
                raise ReflinkUnsupported(exc.errno, f"Filesystem does not support reflinks: {exc.strerror}") from exc
            raise


def _clone_macos(src: Path, dst: Path) -> None:
    libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
    clonefile = libc.clonefile
    clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    clonefile.restype = ctypes.c_int
    if clonefile(os.fsencode(src), os.fsencode(dst), 0) != 0:
        err = ctypes.get_errno()
        if err in {errno.ENOTSUP, errno.EXDEV, errno.ENOSYS}:
            raise ReflinkUnsupported(err, "Filesystem does not support clonefile")
        raise OSError(err, os.strerror(err), str(dst))


def _clone_windows(src: Path, dst: Path) -> None:  # pragma: no cover - Windows only
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)

    class DuplicateExtents(ctypes.Structure):
        _fields_ = [
            ("FileHandle", wintypes.HANDLE),
            ("SourceFileOffset", ctypes.c_longlong),
            ("TargetFileOffset", ctypes.c_longlong),
            ("ByteCount", ctypes.c_longlong),
        ]

    FSCTL_DUPLICATE_EXTENTS_TO_FILE = 0x00098344
    FSCTL_SET_SPARSE = 0x000900C4
    size = src.stat().st_size
    # ReFS clones in cluster-sized regions; the target must be pre-sized.
    with open(src, "rb") as source, open(dst, "wb") as target:
        import msvcrt

        src_handle = msvcrt.get_osfhandle(source.fileno())
        dst_handle = msvcrt.get_osfhandle(target.fileno())
        returned = wintypes.DWORD(0)
        kernel.DeviceIoControl(dst_handle, FSCTL_SET_SPARSE, None, 0, None, 0, ctypes.byref(returned), None)
        target.truncate(size)
        cluster = 64 * 1024
        offset = 0
        while offset < size:
            count = min(1024 * 1024 * 1024, ((size - offset + cluster - 1) // cluster) * cluster)
            params = DuplicateExtents(src_handle, offset, offset, count)
            ok = kernel.DeviceIoControl(
                dst_handle,
                FSCTL_DUPLICATE_EXTENTS_TO_FILE,
                ctypes.byref(params),
                ctypes.sizeof(params),
                None,
                0,
                ctypes.byref(returned),
                None,
            )
            if not ok:
                code = ctypes.get_last_error()
                # ERROR_INVALID_FUNCTION / ERROR_NOT_SUPPORTED → not ReFS
                if code in {1, 50}:
                    raise ReflinkUnsupported(code, "Volume does not support block cloning (ReFS required)")
                raise ctypes.WinError(code)
            offset += count
        target.truncate(size)


def clone_file(src: Path, dst: Path) -> None:
    """Create ``dst`` as a copy-on-write clone of ``src``. ``dst`` must not exist."""
    src, dst = Path(src), Path(dst)
    if os.path.lexists(dst):
        raise FileExistsError(errno.EEXIST, "Clone target already exists", str(dst))
    try:
        if sys.platform.startswith("linux"):
            _clone_linux(src, dst)
        elif sys.platform == "darwin":
            _clone_macos(src, dst)
        elif os.name == "nt":
            _clone_windows(src, dst)
        else:
            raise ReflinkUnsupported(errno.ENOSYS, f"Reflinks are not implemented on {sys.platform}")
    except BaseException:
        if sys.platform != "darwin":  # clonefile never leaves a partial target
            try:
                dst.unlink()
            except OSError:
                pass
        raise


def probe(directory: Path) -> dict[str, Any]:
    """Check whether ``directory``'s filesystem can clone, by cloning a scratch file."""
    directory = Path(directory)
    result: dict[str, Any] = {"path": str(directory), "supported": False, "reason": ""}
    if not directory.is_dir():
        result["reason"] = "Directory not found"
        return result
    try:
        with tempfile.TemporaryDirectory(prefix=".audiotheca-reflink-", dir=directory) as scratch:
            src = Path(scratch) / "probe.src"
            dst = Path(scratch) / "probe.dst"
            src.write_bytes(os.urandom(64 * 1024))
            clone_file(src, dst)
            if dst.read_bytes() != src.read_bytes():
                result["reason"] = "Clone verification failed"
                return result
            # Copy-on-write check: writing the clone must not change the source.
            original = src.read_bytes()
            with open(dst, "r+b") as handle:
                handle.write(b"\0" * 16)
            if src.read_bytes() != original:
                result["reason"] = "Clone shares writes with its source"
                return result
    except ReflinkUnsupported as exc:
        result["reason"] = str(exc.strerror or exc)
        return result
    except OSError as exc:
        result["reason"] = f"Probe failed: {exc}"
        return result
    result["supported"] = True
    result["reason"] = "Copy-on-write clones are available"
    return result


def _sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        while chunk := handle.read(_HASH_CHUNK):
            hasher.update(chunk)
    return hasher.hexdigest()


def _rename_exclusive(src: Path, dst: Path) -> None:
    from audiotheca.cross_volume import rename_exclusive

    rename_exclusive(src, dst)


def _can_retire(path: Path) -> bool:
    from audiotheca.cross_volume import _can_retire as can_retire

    return can_retire(path)


def _discard(path: Path) -> None:
    Path(path).unlink(missing_ok=True)


def _identity(path: Path) -> tuple[list[int], str]:
    from audiotheca.cross_volume import object_id
    from audiotheca.file_integrity import content_identity

    return object_id(path), content_identity(path)


def _same(path: Path, object_id: list[int] | None, identity: str) -> bool:
    try:
        return bool(object_id) and os.path.lexists(path) and _identity(path) == (object_id, identity)
    except (OSError, ValueError):
        return False


OP = "reflink_replace"


def apply(keeper: Path, duplicate: Path, expected: str) -> dict[str, Any]:
    """Replace ``duplicate`` with a reflink clone of ``keeper`` without losing a concurrent save.

    Both files must still hash to ``expected``. The clone is built and verified beside the
    duplicate. The ledger records the original, its private claim path and the clone before
    anything is renamed. The original is then claimed with an exclusive rename and checked
    again (inode and bytes), the clone is published only into the vacant path, and the
    original is retired only after the published clone verifies. Any conflict keeps a
    recoverable original; a crash at any point is reconciled from the recovery screen.
    """
    from audiotheca import transaction_ledger as ledger
    from audiotheca.local_storage import locked

    keeper, duplicate = Path(keeper), Path(duplicate)
    if keeper.is_symlink() or duplicate.is_symlink():
        raise ValueError("A symlink requires review")
    if not keeper.is_file() or not duplicate.is_file():
        raise FileNotFoundError("Keeper or duplicate is missing")
    if os.path.samefile(keeper, duplicate):
        raise ValueError("Keeper and duplicate are the same file (already hardlinked)")
    if _sha256(keeper) != expected:
        raise ValueError("Keeper changed since the plan")
    before = duplicate.stat()
    original_id, original_identity = _identity(duplicate)
    if _sha256(duplicate) != expected:
        raise ValueError("Duplicate changed since the plan")
    token = f"{os.getpid()}-{os.urandom(4).hex()}"
    temp = duplicate.with_name(f".{duplicate.name}.reflink-{token}")
    claim = duplicate.with_name(f".{duplicate.name}.reflink-original-{token}")
    clone_file(keeper, temp)
    entry = batch = None
    claimed = published = False
    retained = ""
    try:
        if _sha256(temp) != expected:
            raise OSError("Clone does not match the keeper")
        try:
            os.chmod(temp, before.st_mode & 0o7777)
            os.utime(temp, ns=(before.st_atime_ns, before.st_mtime_ns))
        except OSError:
            pass
        if hasattr(os, "chown") and os.name != "nt":
            try:
                os.chown(temp, before.st_uid, before.st_gid)
            except OSError:
                pass
        clone_id, clone_identity = _identity(temp)
        if clone_identity != original_identity:
            raise OSError("Clone does not match the duplicate")
        with locked(ledger.LEDGER_PATH.with_suffix(".lock")):
            batch = ledger.new_batch_id()
            entry = ledger.log_move(batch_id=batch, src=duplicate, dst=claim, op=OP, meta={
                "identity": original_identity, "object_id": original_id, "clone_temp": str(temp),
                "clone_id": clone_id, "keeper": str(keeper)})
            _rename_exclusive(duplicate, claim)
            claimed = True
            if not _same(claim, original_id, original_identity):
                raise ValueError("Duplicate changed while the clone was prepared; the newer file was kept")
            _rename_exclusive(temp, duplicate)
            published = True
            if not _same(duplicate, clone_id, original_identity):
                raise ValueError("Published clone changed during publication; the original was kept")
            ledger.commit_move(entry, batch_id=batch, object_id=clone_id)
        # The clone is published and recorded. Checking for open handles (lsof can take
        # seconds) happens outside the ledger lock so other moves are not held up.
        try:
            can_discard = _can_retire(claim) and _same(claim, original_id, original_identity)
            if can_discard:
                _discard(claim)
        except OSError:
            can_discard = False
        if not can_discard:
            ledger._append({"id": entry, "batch_id": batch, "status": "committed",
                            "cleanup_error": f"Original retained for an open file: {claim}"})
            retained = str(claim)
    except (OSError, ValueError) as exc:
        if claimed and not published and not os.path.lexists(duplicate):
            # Put the claimed object back, whatever it now holds.
            _rename_exclusive(claim, duplicate)
            claimed = False
        if entry and not claimed:
            ledger.fail_move(entry, batch_id=batch, error=str(exc))
        # A claimed original that cannot go back stays pending for the recovery screen.
        raise
    finally:
        if not published and os.path.lexists(temp):
            _discard(temp)
    # bytes: space freed. A retained original (open in another program) frees nothing yet.
    return {"keeper": str(keeper), "duplicate": str(duplicate), "method": "reflink",
            "bytes": 0 if retained else before.st_size, "original_retained": retained}


def interrupted_state(row: dict[str, Any]) -> tuple[str, str, list[str]]:
    """Classify an interrupted reflink replacement from its ledger receipt."""
    duplicate, claim = Path(row["src"]), Path(row["dst"])
    identity, original_id = row.get("identity") or "", row.get("object_id")
    held = _same(claim, original_id, identity)
    if not held and not os.path.lexists(claim) and _same(duplicate, original_id, identity):
        return "not_moved", "The clone was never published. The duplicate is untouched.", ["dismiss", "resolved"]
    if held and not os.path.lexists(duplicate):
        return "held_original", ("The clone stopped after setting the duplicate aside. "
                                 "Restore puts it back."), ["restore", "resolved"]
    if held and _same(duplicate, row.get("clone_id"), identity):
        return "clone_published", ("The verified clone is in place. Finish removes the set-aside original "
                                   "when no program has it open."), ["finish", "resolved"]
    if held:
        return "held_conflict", (f"The original is preserved at {claim}, but {duplicate} now holds another "
                                 "item. Move that item aside, then restore."), ["restore", "resolved"]
    return "manual", "The duplicate changed during the clone. Inspect both paths, then mark it resolved.", \
        ["resolved"]


def resolve_interrupted(row: dict[str, Any], action: str) -> None:
    """Restore or finish an interrupted replacement. Caller holds the ledger lock and re-read the row."""
    from audiotheca import transaction_ledger as ledger

    state, _detail, actions = interrupted_state(row)
    if action not in actions:
        raise ValueError(f"'{action}' is not available for this item ({state})")
    duplicate, claim = Path(row["src"]), Path(row["dst"])
    temp = Path(row["clone_temp"]) if row.get("clone_temp") else None
    if action == "dismiss":
        ledger.fail_move(row["id"], batch_id=row["batch_id"], error="Closed from the recovery screen (duplicate untouched)")
    elif action == "restore":
        try:
            _rename_exclusive(claim, duplicate)
        except FileExistsError as exc:
            raise ValueError(f"{duplicate} is occupied; the original stays at {claim}") from exc
        if not _same(duplicate, row.get("object_id"), row.get("identity") or ""):
            raise ValueError(f"Restored file at {duplicate} does not verify. Inspect it.")
        ledger.mark_reversed(row["id"], batch_id=row["batch_id"], note="Original restored from the recovery screen")
    elif action == "finish":
        if not _can_retire(claim):
            raise ValueError(f"The original at {claim} is still open in another program. Close it and retry.")
        _discard(claim)
        ledger.commit_move(row["id"], batch_id=row["batch_id"], object_id=row.get("clone_id"))
    if temp and temp != duplicate and os.path.lexists(temp) and state != "clone_published":
        _discard(temp)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", type=Path, help="report whether DIR supports reflinks")
    parser.add_argument("--keeper", type=Path)
    parser.add_argument("--duplicate", type=Path)
    parser.add_argument("--sha256")
    args = parser.parse_args(argv)
    if args.probe:
        result = probe(args.probe)
        print(("[OK] " if result["supported"] else "[--] ") + f"{result['path']}: {result['reason']}")
        return 0 if result["supported"] else 2
    if not (args.keeper and args.duplicate and args.sha256):
        parser.error("--keeper, --duplicate and --sha256 are required")
    try:
        result = apply(args.keeper, args.duplicate, args.sha256)
    except ReflinkUnsupported as exc:
        print(f"[SKIP] {args.duplicate}: {exc.strerror or exc}", file=sys.stderr)
        return 3
    except (OSError, ValueError) as exc:
        print(f"[FAIL] {args.duplicate}: {exc}", file=sys.stderr)
        return 1
    if result["original_retained"]:
        print(f"[CLONED, original retained at {result['original_retained']}] {args.duplicate} -> {args.keeper}"
              " (a program has it open; delete it after closing that program to free the space)")
        return 4
    print(f"[CLONED] {args.duplicate} -> {args.keeper}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
