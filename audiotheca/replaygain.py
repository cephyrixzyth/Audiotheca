"""Write ReplayGain 2 / EBU R128 volume tags from health-check loudness.

Players read these tags to play every track (or every album) at the same
volume without changing the audio. The gains come from the loudness the
library health check measured, so nothing is decoded again here.

* Track gain: ``target - track loudness``. Album gain: ``target - album
  loudness``, where an album is a folder (or files sharing an album tag) and
  its loudness is the duration-weighted energy mean of its tracks.
* Peaks are linear: the sample peak by default (what the ReplayGain spec and
  most players expect), or the true peak.
* Presets: ReplayGain 2 (-18 LUFS), EBU R128 broadcast (-23 LUFS), streaming
  (-14 LUFS) or any target. "Prevent clipping" lowers a gain that would push
  the peak over full scale.

Tags per format: Vorbis comments for FLAC and Ogg Vorbis, ``R128_*_GAIN``
(Q7.8 relative to -23 LUFS, RFC 7845) for Opus, ID3 TXXX frames for MP3, WAV
and AIFF, iTunes freeform atoms for M4A and APEv2 for WavPack and APE.

Every live write records the previous values, so a batch can be undone. Undo
only restores a file whose tags still read as this batch left them.
"""

from __future__ import annotations

import json
import math
import time
import uuid
from pathlib import Path
from typing import Any

from audiotheca import library_health

KEYS = ("REPLAYGAIN_TRACK_GAIN", "REPLAYGAIN_TRACK_PEAK", "REPLAYGAIN_ALBUM_GAIN", "REPLAYGAIN_ALBUM_PEAK",
        "REPLAYGAIN_REFERENCE_LOUDNESS", "R128_TRACK_GAIN", "R128_ALBUM_GAIN")
PRESETS = {
    "replaygain2": {"label": "ReplayGain 2 (-18 LUFS)", "target": -18.0},
    "ebu": {"label": "EBU R128 broadcast (-23 LUFS)", "target": -23.0},
    "streaming": {"label": "Streaming (-14 LUFS)", "target": -14.0},
    "podcast": {"label": "Podcast / spoken word (-16 LUFS)", "target": -16.0},
}
WRITABLE_EXTS = frozenset({".flac", ".ogg", ".oga", ".opus", ".mp3", ".wav", ".wave", ".aif", ".aiff", ".m4a",
                           ".mp4", ".wv", ".ape"})
MAX_FILES = 20_000


class ReplayGainError(Exception):
    pass


def batches_dir() -> Path:
    from api.paths import report_dir

    return report_dir() / "replaygain_batches"


# --------------------------------------------------------------------------- tag I/O


def _kind(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in {".flac", ".ogg", ".oga"}:
        return "vorbis"
    if ext == ".opus":
        return "opus"
    if ext in {".mp3", ".wav", ".wave", ".aif", ".aiff"}:
        return "id3"
    if ext in {".m4a", ".mp4"}:
        return "mp4"
    if ext in {".wv", ".ape"}:
        return "ape"
    raise ReplayGainError(f"Volume tags cannot be written to {ext or 'this'} files")


def _open(path: Path) -> Any:
    try:
        import mutagen  # type: ignore[import-untyped]
    except ImportError as exc:
        raise ReplayGainError("Writing tags needs the mutagen package") from exc
    kind = _kind(path)
    if kind == "ape":
        from mutagen.apev2 import APEv2File  # type: ignore[import-untyped]

        audio = APEv2File(str(path))
    else:
        audio = mutagen.File(str(path))
    if audio is None:
        raise ReplayGainError("The tag reader does not recognise this file")
    if audio.tags is None:
        audio.add_tags()
    return audio


_MP4_PREFIX = "----:com.apple.iTunes:"


def read_tags(path: str | Path) -> dict[str, str]:
    target = Path(path)
    audio = _open(target)
    kind = _kind(target)
    tags = audio.tags
    out: dict[str, str] = {}
    for key in KEYS:
        value: Any = None
        if kind in {"vorbis", "opus"}:
            got = tags.get(key) or tags.get(key.lower())
            value = got[0] if got else None
        elif kind == "id3":
            frame = tags.get("TXXX:" + key) or tags.get("TXXX:" + key.lower())
            value = str(frame.text[0]) if frame and frame.text else None
        elif kind == "mp4":
            got = tags.get(_MP4_PREFIX + key.lower()) or tags.get(_MP4_PREFIX + key)
            value = bytes(got[0]).decode("utf-8", "replace") if got else None
        else:
            got = tags.get(key)
            value = str(got) if got is not None else None
        if value is not None:
            out[key] = str(value)
    return out


def write_tags(path: str | Path, values: dict[str, str | None]) -> None:
    """Set (or, for ``None``, remove) the given keys and save once."""
    target = Path(path)
    audio = _open(target)
    kind = _kind(target)
    tags = audio.tags
    for key, value in values.items():
        if kind in {"vorbis", "opus"}:
            for name in (key, key.lower()):
                if name in tags:
                    del tags[name]
            if value is not None:
                tags[key] = [value]
        elif kind == "id3":
            from mutagen.id3 import TXXX  # type: ignore[import-untyped]

            for name in ("TXXX:" + key, "TXXX:" + key.lower()):
                tags.delall(name)
            if value is not None:
                tags.add(TXXX(encoding=3, desc=key, text=[value]))
        elif kind == "mp4":
            from mutagen.mp4 import MP4FreeForm  # type: ignore[import-untyped]

            for name in (_MP4_PREFIX + key.lower(), _MP4_PREFIX + key):
                if name in tags:
                    del tags[name]
            if value is not None:
                tags[_MP4_PREFIX + key.lower()] = [MP4FreeForm(value.encode("utf-8"))]
        else:
            if key in tags:
                del tags[key]
            if value is not None:
                tags[key] = value
    audio.save()


# --------------------------------------------------------------------------- planning


def _fmt_gain(db: float) -> str:
    return f"{db:+.2f} dB"


def _fmt_peak(linear: float) -> str:
    return f"{linear:.6f}"


def _r128(gain_db: float) -> str:
    return str(max(-32768, min(32767, int(round(gain_db * 256)))))


def clean_options(body: dict[str, Any]) -> dict[str, Any]:
    preset = str(body.get("preset") or "replaygain2")
    if preset == "custom":
        try:
            target = float(body.get("target_lufs"))
        except (TypeError, ValueError) as exc:
            raise ReplayGainError("Give a target loudness in LUFS") from exc
        if not -40 <= target <= -5:
            raise ReplayGainError("Target loudness must be between -40 and -5 LUFS")
    elif preset in PRESETS:
        target = PRESETS[preset]["target"]
    else:
        raise ReplayGainError(f"Unknown preset {preset}")
    mode = str(body.get("mode") or "both")
    if mode not in {"track", "album", "both", "remove"}:
        raise ReplayGainError("mode must be track, album, both or remove")
    peak = str(body.get("peak") or "sample")
    if peak not in {"sample", "true"}:
        raise ReplayGainError("peak must be sample or true")
    album_by = str(body.get("album_by") or "folder")
    if album_by not in {"folder", "tag"}:
        raise ReplayGainError("album_by must be folder or tag")
    return {"preset": preset, "target_lufs": target, "mode": mode, "peak": peak, "album_by": album_by,
            "prevent_clipping": bool(body.get("prevent_clipping", False)),
            "skip_existing": bool(body.get("skip_existing", False)),
            "reference_tag": bool(body.get("reference_tag", True))}


def _album_key(path: Path, record: dict[str, Any] | None, album_by: str) -> str:
    if album_by == "tag":
        try:
            from audiotheca.audio_tags import read_audio_tags

            tags = read_audio_tags(path).get("tags") or {}
            album = tags.get("album")
            if album:
                return f"{path.parent}|{album}"
        except Exception:  # noqa: BLE001
            pass
    return str(path.parent)


def _limited(gain: float, peak: float, prevent: bool) -> tuple[float, bool]:
    if prevent and peak > 0 and peak * 10 ** (gain / 20) > 1.0:
        return round(-20 * math.log10(peak), 2), True
    return gain, False


def plan(paths: list[Path], options: dict[str, Any]) -> dict[str, Any]:
    files = library_health.collect(paths, limit=MAX_FILES)
    rows: list[dict[str, Any]] = []
    albums: dict[str, dict[str, float]] = {}
    measured: list[tuple[Path, dict[str, Any], str]] = []
    for item in files:
        row: dict[str, Any] = {"path": str(item), "status": "ready", "before": {}, "after": {}}
        rows.append(row)
        try:
            _kind(item)
        except ReplayGainError as exc:
            row.update(status="skip", reason=str(exc))
            continue
        try:
            row["before"] = read_tags(item)
        except Exception as exc:  # noqa: BLE001 - damaged tags
            row.update(status="skip", reason=f"Tags could not be read: {exc}")
            continue
        if options["mode"] == "remove":
            row["after"] = {k: None for k in row["before"]}
            if not row["before"]:
                row.update(status="skip", reason="No volume tags to remove")
            continue
        if options["skip_existing"] and ("REPLAYGAIN_TRACK_GAIN" in row["before"] or "R128_TRACK_GAIN" in row["before"]):
            row.update(status="skip", reason="Already has volume tags")
            continue
        record = library_health.stored(item)
        if not record or not library_health._unchanged(item, record, {"loudness": True}):
            row.update(status="needs_check", reason="Not measured yet, or changed since. Run a loudness check first.")
            continue
        m = record["metrics"]
        if m.get("integrated_lufs") is None:
            row.update(status="skip", reason="Too short or too quiet to measure")
            continue
        key = _album_key(item, record, options["album_by"])
        measured.append((item, m, key))
        seconds = float(m.get("duration_s") or 0.0)
        album = albums.setdefault(key, {"energy": 0.0, "seconds": 0.0, "peak": 0.0, "files": 0})
        album["energy"] += 10 ** ((m["integrated_lufs"] + 0.691) / 10) * seconds
        album["seconds"] += seconds
        album["peak"] = max(album["peak"], _peak(m, options["peak"]))
        album["files"] += 1
    by_path = {row["path"]: row for row in rows}
    target = options["target_lufs"]
    for item, m, key in measured:
        row = by_path[str(item)]
        values: dict[str, str | None] = {}
        lufs = m["integrated_lufs"]
        track_peak = _peak(m, options["peak"])
        track_gain, clipped = _limited(round(target - lufs, 2), track_peak, options["prevent_clipping"])
        album = albums[key]
        album_lufs = -0.691 + 10 * math.log10(album["energy"] / album["seconds"]) if album["seconds"] else lufs
        album_gain, album_clipped = _limited(round(target - album_lufs, 2), album["peak"], options["prevent_clipping"])
        is_opus = item.suffix.lower() == ".opus"
        if options["mode"] in {"track", "both"}:
            if is_opus:
                values["R128_TRACK_GAIN"] = _r128(track_gain + (-23.0 - target))
            else:
                values["REPLAYGAIN_TRACK_GAIN"] = _fmt_gain(track_gain)
                values["REPLAYGAIN_TRACK_PEAK"] = _fmt_peak(track_peak)
        if options["mode"] in {"album", "both"}:
            if is_opus:
                values["R128_ALBUM_GAIN"] = _r128(album_gain + (-23.0 - target))
            else:
                values["REPLAYGAIN_ALBUM_GAIN"] = _fmt_gain(album_gain)
                values["REPLAYGAIN_ALBUM_PEAK"] = _fmt_peak(album["peak"])
        if options["reference_tag"] and not is_opus:
            values["REPLAYGAIN_REFERENCE_LOUDNESS"] = f"{target:.2f} LUFS"
        row["after"] = values
        row.update(lufs=lufs, album_lufs=round(album_lufs, 2), track_gain=track_gain, album_gain=album_gain,
                   album=key, album_files=int(album["files"]), limited=clipped or album_clipped)
        if all(row["before"].get(k) == v for k, v in values.items()):
            row.update(status="skip", reason="Tags already match")
    summary: dict[str, int] = {}
    for row in rows:
        summary[row["status"]] = summary.get(row["status"], 0) + 1
    return {"options": options, "rows": rows, "summary": summary, "albums": len(albums)}


def _peak(metrics: dict[str, Any], kind: str) -> float:
    if kind == "true" and metrics.get("true_peak_db") is not None:
        return round(10 ** (metrics["true_peak_db"] / 20), 6)
    return float(metrics.get("sample_peak") or 0.0)


# --------------------------------------------------------------------------- apply / undo


def apply(planned: dict[str, Any]) -> dict[str, Any]:
    batch = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    done: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    for row in planned["rows"]:
        if row["status"] != "ready":
            continue
        path = Path(row["path"])
        try:
            current = read_tags(path)
            if current != row["before"]:
                raise ReplayGainError("Its tags changed since the preview. Preview again.")
            write_tags(path, row["after"])
            after = read_tags(path)
            library_health.refresh_identity(path)
            done.append({"path": str(path), "before": current, "after": after})
        except Exception as exc:  # noqa: BLE001 - report per file
            failed.append({"path": str(path), "error": str(exc)})
    manifest = {"batch": batch, "created": time.time(), "options": planned.get("options"), "files": done}
    if done:
        folder = batches_dir()
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{batch}.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return {"batch": batch if done else None, "written": len(done), "failed": failed}


def list_batches() -> list[dict[str, Any]]:
    folder = batches_dir()
    if not folder.is_dir():
        return []
    out = []
    for item in sorted(folder.glob("*.json"), reverse=True)[:50]:
        try:
            data = json.loads(item.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        out.append({"batch": data.get("batch"), "created": data.get("created"), "files": len(data.get("files") or []),
                    "options": data.get("options"), "undone": bool(data.get("undone"))})
    return out


def undo(batch: str) -> dict[str, Any]:
    if not batch or any(c not in "0123456789abcdef-" for c in batch):
        raise ReplayGainError("Unknown batch")
    path = batches_dir() / f"{batch}.json"
    if not path.is_file():
        raise ReplayGainError("Unknown batch")
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("undone"):
        raise ReplayGainError("This batch was already undone")
    restored, conflicts = 0, []
    for row in data.get("files") or []:
        target = Path(row["path"])
        try:
            if read_tags(target) != row["after"]:
                conflicts.append({"path": row["path"], "error": "Its volume tags changed since; left as they are"})
                continue
            values: dict[str, str | None] = {k: None for k in row["after"]}
            values.update(row["before"])
            write_tags(target, values)
            library_health.refresh_identity(target)
            restored += 1
        except Exception as exc:  # noqa: BLE001
            conflicts.append({"path": row["path"], "error": str(exc)})
    data["undone"] = time.time()
    path.write_text(json.dumps(data, indent=1), encoding="utf-8")
    return {"restored": restored, "conflicts": conflicts}
