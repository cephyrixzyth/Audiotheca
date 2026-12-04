"""Verified cross-volume moves. Reserve private work directories on both filesystems."""

from __future__ import annotations

import ctypes
import errno
import os
import shutil
import stat
import sys
import subprocess
import tempfile
from pathlib import Path

from audiotheca.file_integrity import content_identity


def object_id(path: Path) -> list[int]:
    info = path.lstat()
    return [info.st_dev, info.st_ino]


# errnos meaning "this filesystem or kernel has no exclusive rename", not "the rename failed".
_NO_EXCLUSIVE_RENAME = {errno.EINVAL, errno.ENOSYS, errno.ENOTSUP, errno.EOPNOTSUPP}


def rename_exclusive(src: Path, dst: Path) -> None:
    """Rename without replacing an intervening directory entry."""
    if os.name == "nt":
        os.rename(src, dst)
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin" and hasattr(libc, "renamex_np"):
        result = libc.renamex_np(os.fsencode(src), os.fsencode(dst), 4)  # RENAME_EXCL
        error = ctypes.get_errno() if result else 0
    elif sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        result = libc.renameat2(-100, os.fsencode(src), -100, os.fsencode(dst), 1)  # RENAME_NOREPLACE
        error = ctypes.get_errno() if result else 0
    else:
        error = errno.ENOSYS
    if not error:
        return
    if error not in _NO_EXCLUSIVE_RENAME or not os.path.lexists(src):
        raise OSError(error, os.strerror(error), str(dst))
    # Network shares (SMB/CIFS, NFS) and FUSE pools such as Unraid's /mnt/user often
    # reject the exclusive flag. Fall back to check-then-rename; callers hold the
    # ledger lock, so only an outside writer could slip in between.
    _rename_if_absent(src, dst)


def _rename_if_absent(src: Path, dst: Path) -> None:
    if os.path.lexists(dst):
        raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), str(dst))
    os.rename(src, dst)


_STABLE_IDS: dict[int, bool] = {}


def ids_stable(path: Path) -> bool:
    """Whether the filesystem holding ``path`` keeps a file's ID when it is renamed.

    Most do. Pooled volumes such as StableBit DrivePool assign a new ID on rename, so an
    ID recorded before a move cannot identify the file afterwards. Probed once per device
    with a scratch file; assumed stable when the probe cannot run.
    """
    path = Path(path)
    try:
        device = path.lstat().st_dev
    except OSError:
        return True
    if device in _STABLE_IDS:
        return _STABLE_IDS[device]
    folder = path if path.is_dir() and not path.is_symlink() else path.parent
    stable = True
    try:
        fd, name = tempfile.mkstemp(prefix=".audiotheca-idprobe-", dir=folder)
        os.close(fd)
        probe = Path(name)
        renamed = probe.with_name(probe.name + ".renamed")
        try:
            before = object_id(probe)
            os.rename(probe, renamed)
            stable = object_id(renamed) == before
        finally:
            probe.unlink(missing_ok=True)
            renamed.unlink(missing_ok=True)
    except OSError:
        return True
    _STABLE_IDS[device] = stable
    return stable


def same_object(path: Path, expected_id: list[int] | None) -> bool:
    """``path`` is the recorded object: same ID, or same device where IDs do not survive renames.

    Callers still compare content, so on such volumes an edited file is never taken for
    the recorded one; only an identical replacement goes unnoticed.
    """
    if not expected_id or not os.path.lexists(path):
        return False
    current = object_id(path)
    if current == list(expected_id):
        return True
    return current[0] == expected_id[0] and not ids_stable(path)


def matches(path: Path, identity: str, expected_id: list[int] | None) -> bool:
    return bool(expected_id and same_object(path, expected_id) and content_identity(path) == identity)


def _sync_directory(path: Path) -> None:
    if os.name == "nt":
        return
    import errno
    fd = os.open(path, os.O_RDONLY)
    try:
        try:
            os.fsync(fd)
        except OSError as exc:
            if exc.errno not in (errno.EINVAL, errno.ENOTSUP):
                raise
    finally:
        os.close(fd)


def _copy(src: Path, target: Path) -> None:
    if sys.platform == "darwin":
        # Preserve resource forks, Finder metadata and extended attributes where the
        # target filesystem supports them. Failed native copies retain the source.
        result = subprocess.run(["/usr/bin/ditto", "--rsrc", "--extattr", str(src), str(target)], capture_output=True)
        if result.returncode:
            raise OSError(result.stderr.decode(errors="replace").strip() or "macOS copy failed")
    elif src.is_dir():
        shutil.copytree(src, target, symlinks=True, copy_function=shutil.copy2)
    else:
        shutil.copy2(src, target, follow_symlinks=False)
    if src.is_dir():
        for directory, _, files in os.walk(target, topdown=False):
            for name in files:
                path = Path(directory) / name
                if not path.is_symlink():
                    _flush_file(path)
            _sync_directory(Path(directory))
    else:
        _flush_file(target)


def _flush_file(path: Path) -> None:
    """Make a copied file durable.

    Windows rejects fsync on a read-only handle (EBADF) and refuses a writable handle on a
    file with the read-only attribute. Flush through a writable handle, clearing that
    attribute for the flush and putting it back afterwards.
    """
    if os.name != "nt":
        with path.open("rb") as stream:
            os.fsync(stream.fileno())
        return
    mode = path.stat().st_mode
    read_only = not mode & stat.S_IWRITE
    if read_only:
        os.chmod(path, mode | stat.S_IWRITE)
    try:
        with path.open("r+b") as stream:
            stream.flush()
            os.fsync(stream.fileno())
    finally:
        if read_only:
            os.chmod(path, mode)


def _remove_copy(path: Path) -> None:
    def writable_retry(function, name, _exc):
        # Windows will not delete a read-only file; private copies may carry that attribute.
        os.chmod(name, stat.S_IWRITE | stat.S_IREAD)
        function(name)

    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path, onexc=writable_retry)
    else:
        try:
            path.unlink()
        except PermissionError:
            if os.name != "nt":
                raise
            os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
            path.unlink()


def _remove_empty(workdir: Path) -> None:
    try:
        workdir.rmdir()
    except OSError:
        pass


def _can_retire(held: Path) -> bool:
    # The name is private after the exclusive rename. Preserve the old inode when an
    # editor already has it open, or when this host cannot inspect local open handles.
    if os.name == "nt":
        from audiotheca.hardlink import _locked_input
        try:
            files = (p for p in held.rglob("*") if p.is_file()) if held.is_dir() else [held]
            for path in files:
                with _locked_input(path):
                    pass
        except OSError:
            return False
        return True
    lsof = shutil.which("lsof")
    if not lsof:
        return False
    selector = ["+D", str(held)] if held.is_dir() else ["--", str(held)]
    try:
        result = subprocess.run([lsof, "-nP", "-t", *selector], capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return False
    # Exit 1 with no PIDs means nothing has it open. lsof often warns on stderr about
    # unrelated mounts (FUSE, gvfs, overlay); those warnings do not mean the file is open.
    return result.returncode == 1 and not result.stdout.strip()


def transfer(src: Path, dst: Path, identity: str, src_id: list[int], record) -> list[int]:
    """Copy, verify, atomically publish and reconcile source ownership before retiring the original."""
    dest_dir = Path(tempfile.mkdtemp(prefix=".audiotheca-copy-", dir=dst.parent))
    temp = dest_dir / "payload"
    try:
        source_dir = Path(tempfile.mkdtemp(prefix=".audiotheca-move-", dir=src.parent))
    except OSError:
        _remove_empty(dest_dir)
        raise
    held = source_dir / "original"
    receipt = {"source": str(src), "destination": str(dst), "held": str(held), "temp": str(temp),
               "source_id": src_id, "copy_id": None, "temp_dir_id": object_id(dest_dir)}
    published = False
    try:
        record(receipt)
        _copy(src, temp)
        if content_identity(temp) != identity or not matches(src, identity, src_id):
            raise ValueError("Source changed while copying across volumes")
        receipt["copy_id"] = object_id(temp)
        record(receipt)
        # Claim the original name atomically. If another object replaced it, return that
        # exact object to its original location. An occupied restore location is never overwritten.
        rename_exclusive(src, held)
        _sync_directory(src.parent)
        if not matches(held, identity, src_id):
            raise ValueError("Original changed before publication")
        rename_exclusive(temp, dst)
        _sync_directory(dst.parent)
        published = True
        if not matches(dst, identity, receipt["copy_id"]) or not matches(held, identity, src_id):
            raise ValueError("Contents changed during publication; both copies retained")
        try:
            if _can_retire(held) and matches(held, identity, src_id):
                _remove_copy(held)
            else:
                record({**receipt, "cleanup_error": f"Original retained for an open file or unverified cleanup: {held}"})
        except OSError as exc:
            record({**receipt, "cleanup_error": str(exc)})
        return receipt["copy_id"]
    except (OSError, ValueError):
        if os.path.lexists(held) and not os.path.lexists(src):
            rename_exclusive(held, src)
            _sync_directory(src.parent)
        # A published destination is never deleted on error. Its verified source, or a
        # changed original, remains at the source path or recorded holding path for review.
        raise
    finally:
        if not published and os.path.lexists(temp):
            _remove_copy(temp)
        _remove_empty(dest_dir)
        _remove_empty(source_dir)


class HeldOriginalConflict(ValueError):
    """The original is safe at its holding path, but something new occupies the source path."""


def interrupted_outcome(receipt: dict, identity: str, *, apply: bool) -> str:
    """Reconcile a crash using recorded inode and content evidence.

    Returns ``"source"`` when the original never left its path, ``"destination"`` when the
    verified copy was published, and ``"held"`` when inspection (``apply=False``) finds the
    original only at its private holding path. With ``apply=True`` a held original is put
    back with an exclusive rename and verified, and ``"restored"`` is returned. A source path
    that something else now occupies raises :class:`HeldOriginalConflict`; both versions stay.
    """
    src, dst = Path(receipt["source"]), Path(receipt["destination"])
    held = Path(receipt["held"])
    temp = Path(receipt["temp"])
    def clean_private_temp():
        if apply and temp.parent.exists() and object_id(temp.parent) == receipt.get("temp_dir_id"):
            if os.path.lexists(temp):
                _remove_copy(temp)
            _remove_empty(temp.parent)
    held_original = matches(held, identity, receipt["source_id"])
    if os.path.lexists(src):
        if matches(src, identity, receipt["source_id"]) and not os.path.lexists(dst) and not os.path.lexists(held):
            clean_private_temp()
            return "source"
        if held_original and not os.path.lexists(dst):
            raise HeldOriginalConflict(
                f"The original is preserved at {held}, but {src} is occupied by another item. "
                "Move that item aside, then restore.")
        raise ValueError(f"Transfer has conflicting endpoints. Inspect {src}, {dst} and {held}")
    if matches(dst, identity, receipt.get("copy_id")):
        if os.path.lexists(held) and not held_original:
            raise ValueError(f"Staged bytes survived; a second version remains at {held}")
        # Retain a surviving held copy from an interrupted cleanup. It can contain files
        # still open by another application and is documented in the ledger.
        return "destination"
    if not os.path.lexists(dst) and held_original:
        if not apply:
            return "held"
        try:
            rename_exclusive(held, src)
        except FileExistsError as exc:
            raise HeldOriginalConflict(
                f"The original is preserved at {held}, but {src} is occupied by another item.") from exc
        _sync_directory(src.parent)
        if not matches(src, identity, receipt["source_id"]):
            raise ValueError(f"Restored original at {src} does not match the recorded file. Inspect it.")
        _remove_empty(held.parent)
        clean_private_temp()
        return "restored"
    raise ValueError(f"Transfer needs manual reconciliation: {src}, {dst}, {held}")
