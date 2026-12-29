"""Preset library: find synth and effect presets on disk and sort them by the plugin they belong to.

Formats read (name, plugin, vendor, author, category and tags where the
format stores them):

* VST2 ``.fxp`` / ``.fxb`` (plugin ID and program name)
* VST3 ``.vstpreset`` (class ID, and the plugin, vendor and category from its
  metadata block)
* NKS ``.nksf`` / ``.nksfx`` (name, vendor, product, author, types, modes,
  bank, comment)
* Audio Unit ``.aupreset`` (name, manufacturer and subtype codes)
* Ableton ``.adg`` / ``.adv`` (device chains and device presets)
* Bitwig ``.bwpreset``, ``.vital``, ``.h2p`` (u-he), ``.tfx``, ``.phaseplant``,
  ``.SerumPreset``, ``.fxbank`` and similar files are listed by their folder.

When a format does not say which plugin it is for, the nearest folder named
like a known plugin (from the plugin ledger) or the folder above ``Presets``
is used. Results are cached in the reports folder.
"""

from __future__ import annotations

import gzip
import json
import os
import plistlib
import re
import sqlite3
import struct
import threading
import time
from pathlib import Path
from typing import Any

PRESET_EXTS = {
    ".fxp": "VST2", ".fxb": "VST2 bank", ".vstpreset": "VST3", ".nksf": "NKS", ".nksfx": "NKS effect",
    ".aupreset": "Audio Unit", ".adg": "Ableton rack", ".adv": "Ableton device", ".bwpreset": "Bitwig",
    ".vital": "Vital", ".h2p": "u-he", ".tfx": "Tone2", ".phaseplant": "Phase Plant", ".serumpreset": "Serum 2",
    ".nmsv": "Massive", ".ksd": "Preset", ".spf": "Preset", ".xpf": "Preset", ".mmp": "Preset", ".patch": "Preset",
    ".preset": "Preset", ".fxbank": "Preset bank", ".sylenth1": "Preset", ".pgm": "Program", ".nki": "Kontakt",
    ".nkm": "Kontakt multi", ".ens": "Reaktor", ".multisample": "Bitwig multisample", ".sfz": "SFZ",
}
_lock = threading.Lock()
_GENERIC = {"presets", "preset", "patches", "patch", "user", "factory", "banks", "bank", "sounds", "library",
            "documents", "content", "data", "vst", "vst3", "plugins", "programs"}


class PresetError(Exception):
    pass


# --------------------------------------------------------------------------- minimal MessagePack reader (NKS)


def _unpack(data: bytes, pos: int = 0) -> tuple[Any, int]:
    b = data[pos]
    pos += 1
    if b <= 0x7F:
        return b, pos
    if 0x80 <= b <= 0x8F:
        return _map(data, pos, b & 0x0F)
    if 0x90 <= b <= 0x9F:
        return _array(data, pos, b & 0x0F)
    if 0xA0 <= b <= 0xBF:
        n = b & 0x1F
        return data[pos:pos + n].decode("utf-8", "replace"), pos + n
    if b >= 0xE0:
        return b - 0x100, pos
    simple = {0xC0: None, 0xC2: False, 0xC3: True}
    if b in simple:
        return simple[b], pos
    fixed = {0xCC: ">B", 0xCD: ">H", 0xCE: ">I", 0xCF: ">Q", 0xD0: ">b", 0xD1: ">h", 0xD2: ">i", 0xD3: ">q",
             0xCA: ">f", 0xCB: ">d"}
    if b in fixed:
        size = struct.calcsize(fixed[b])
        return struct.unpack(fixed[b], data[pos:pos + size])[0], pos + size
    if b in (0xD9, 0xDA, 0xDB, 0xC4, 0xC5, 0xC6):
        width = {0xD9: 1, 0xC4: 1, 0xDA: 2, 0xC5: 2, 0xDB: 4, 0xC6: 4}[b]
        n = int.from_bytes(data[pos:pos + width], "big")
        pos += width
        raw = data[pos:pos + n]
        return (raw.decode("utf-8", "replace") if b >= 0xD9 else raw), pos + n
    if b in (0xDC, 0xDD):
        width = 2 if b == 0xDC else 4
        return _array(data, pos + width, int.from_bytes(data[pos:pos + width], "big"))
    if b in (0xDE, 0xDF):
        width = 2 if b == 0xDE else 4
        return _map(data, pos + width, int.from_bytes(data[pos:pos + width], "big"))
    raise PresetError(f"Unsupported MessagePack byte {b:#x}")


def _array(data: bytes, pos: int, n: int) -> tuple[list[Any], int]:
    out = []
    for _ in range(n):
        value, pos = _unpack(data, pos)
        out.append(value)
    return out, pos


def _map(data: bytes, pos: int, n: int) -> tuple[dict[Any, Any], int]:
    out = {}
    for _ in range(n):
        key, pos = _unpack(data, pos)
        value, pos = _unpack(data, pos)
        out[key] = value
    return out, pos


# --------------------------------------------------------------------------- readers


def _fxp(raw: bytes) -> dict[str, Any]:
    if raw[:4] != b"CcnK" or len(raw) < 56:
        raise PresetError("Not a VST2 preset")
    magic = raw[8:12]
    plugin_id = raw[16:20].decode("latin-1")
    out: dict[str, Any] = {"plugin_id": plugin_id, "bank": magic in (b"FBCh", b"FxBk")}
    if magic in (b"FxCk", b"FPCh"):
        out["name"] = raw[28:56].split(b"\x00")[0].decode("latin-1", "replace").strip()
    if magic in (b"FxBk", b"FBCh"):
        out["programs"] = struct.unpack(">I", raw[24:28])[0]
    return out


def _vstpreset(raw: bytes) -> dict[str, Any]:
    if raw[:4] != b"VST3" or len(raw) < 48:
        raise PresetError("Not a VST3 preset")
    out: dict[str, Any] = {"class_id": raw[8:40].decode("latin-1")}
    list_offset = struct.unpack("<q", raw[40:48])[0]
    if raw[list_offset:list_offset + 4] == b"List":
        count = struct.unpack("<I", raw[list_offset + 4:list_offset + 8])[0]
        for i in range(min(count, 32)):
            base = list_offset + 8 + i * 20
            chunk_id = raw[base:base + 4]
            offset, size = struct.unpack("<qq", raw[base + 4:base + 20])
            if chunk_id == b"Info":
                xml = raw[offset:offset + size].decode("utf-8", "replace")
                for attr, key in (("PlugInName", "plugin"), ("PlugInCategory", "category"), ("MediaType", "media"),
                                  ("Name", "name"), ("Vendor", "vendor"), ("Author", "author"),
                                  ("MusicalCategory", "category"), ("MusicalInstrument", "instrument"),
                                  ("MusicalStyle", "style"), ("MusicalCharacter", "character")):
                    match = re.search(rf'id="{attr}"\s+value="([^"]*)"', xml) or \
                        re.search(rf"<Attr[^>]*id=\"[^\"]*{attr}\"[^>]*value=\"([^\"]*)\"", xml)
                    if match and match.group(1) and key not in out:
                        out[key] = match.group(1)
    return out


def _nksf(raw: bytes) -> dict[str, Any]:
    if raw[:4] != b"RIFF" or raw[8:12] != b"NIKS":
        raise PresetError("Not an NKS preset")
    out: dict[str, Any] = {}
    pos = 12
    while pos + 8 <= len(raw):
        chunk, size = struct.unpack("<4sI", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + size]
        pos += 8 + size + (size & 1)
        if chunk == b"NISI" and len(body) > 4:
            meta, _ = _unpack(body, 4)
            if isinstance(meta, dict):
                out.update({"name": meta.get("name"), "vendor": meta.get("vendor"), "author": meta.get("author"),
                            "comment": meta.get("comment"), "bank": " / ".join(meta.get("bankchain") or []),
                            "plugin": meta.get("deviceType") and (meta.get("bankchain") or [None])[0],
                            "tags": sorted({str(t) for group in (meta.get("types") or []) for t in group if t} |
                                           {str(m) for m in meta.get("modes") or []})})
        elif chunk == b"PLID" and len(body) > 4:
            meta, _ = _unpack(body, 4)
            if isinstance(meta, dict) and meta.get("VST.magic") is not None:
                magic = int(meta["VST.magic"])
                out["plugin_id"] = magic.to_bytes(4, "big", signed=magic < 0).decode("latin-1", "replace")
    return {k: v for k, v in out.items() if v}


def _aupreset(raw: bytes) -> dict[str, Any]:
    try:
        data = plistlib.loads(raw)
    except Exception as exc:  # noqa: BLE001
        raise PresetError("Not an Audio Unit preset") from exc

    def code(value: Any) -> str:
        try:
            return int(value).to_bytes(4, "big", signed=int(value) < 0).decode("latin-1")
        except (TypeError, ValueError, OverflowError):
            return ""

    return {"name": data.get("name"), "manufacturer_code": code(data.get("manufacturer")),
            "plugin_id": code(data.get("subtype"))}


def _ableton(raw: bytes) -> dict[str, Any]:
    try:
        xml = gzip.decompress(raw)[:2_000_000].decode("utf-8", "replace")
    except OSError as exc:
        raise PresetError("Not an Ableton preset") from exc
    devices = re.findall(r"<(?:PluginDevice|AuPluginDevice|[A-Z][A-Za-z]+(?:Device|Rack|Simpler|Sampler|Operator))\b",
                         xml)
    plugins = re.findall(r'<PlugName Value="([^"]+)"', xml)
    names = sorted({d.lstrip("<") for d in devices})[:20]
    return {"devices": names, "plugin": plugins[0] if plugins else (names[0] if len(names) == 1 else None)}


def _vital(raw: bytes) -> dict[str, Any]:
    data = json.loads(raw.decode("utf-8", "replace"))
    return {"name": data.get("preset_name"), "author": data.get("author"), "category": data.get("preset_style"),
            "comment": data.get("comments"), "plugin": "Vital"}


def _h2p(raw: bytes) -> dict[str, Any]:
    text = raw[:20000].decode("utf-8", "replace")
    meta = re.search(r"/\*@Meta(.*?)\*/", text, re.S)
    out: dict[str, Any] = {}
    if meta:
        for key in ("Author", "Description", "Usage", "Categories", "Features", "Character", "Bank"):
            match = re.search(rf"^{key}:\s*\n?\s*'?(.*?)'?\s*$", meta.group(1), re.M)
            if match and match.group(1).strip("'"):
                out[{"Description": "comment", "Categories": "category", "Features": "tags",
                     "Character": "character"}.get(key, key.lower())] = match.group(1).strip("'")
    return out


READERS = {".fxp": _fxp, ".fxb": _fxp, ".vstpreset": _vstpreset, ".nksf": _nksf, ".nksfx": _nksf,
           ".aupreset": _aupreset, ".adg": _ableton, ".adv": _ableton, ".vital": _vital, ".h2p": _h2p}


def _known_plugins() -> dict[str, str]:
    try:
        from audiotheca import daw_projects

        return {k: v["name"] for k, v in daw_projects._known_plugin_names().items()}  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return {}


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _folder_plugin(path: Path, root: Path, known: dict[str, str]) -> str:
    parts = list(path.relative_to(root).parent.parts) if path.is_relative_to(root) else list(path.parent.parts[-4:])
    for part in reversed(parts):
        if _squash(part) in known:
            return known[_squash(part)]
    for i, part in enumerate(parts):
        if part.lower() in {"presets", "patches", "preset"} and i > 0:
            return parts[i - 1]
    meaningful = [p for p in parts if p.lower() not in _GENERIC]
    return meaningful[0] if meaningful else (root.name if root.name.lower() not in _GENERIC else "")


def describe(path: Path, root: Path, known: dict[str, str] | None = None) -> dict[str, Any]:
    known = known if known is not None else _known_plugins()
    ext = path.suffix.lower()
    out: dict[str, Any] = {"path": str(path), "name": path.stem, "format": PRESET_EXTS.get(ext, "Preset"),
                           "ext": ext[1:]}
    reader = READERS.get(ext)
    if reader:
        try:
            found = reader(path.read_bytes()[:8 * 1024 * 1024])
            out.update({k: v for k, v in found.items() if v not in (None, "", [])})
        except (PresetError, OSError, ValueError, struct.error, IndexError, UnicodeDecodeError) as exc:
            out["error"] = str(exc)
    if not out.get("plugin"):
        out["plugin"] = _folder_plugin(path, root, known) or "Unknown"
        out["plugin_from"] = "folder"
    if not out.get("name"):
        out["name"] = path.stem
    folder = path.parent.name
    if folder.lower() not in _GENERIC and _squash(folder) != _squash(out["plugin"]) and "category" not in out:
        out["category"] = folder
    return out


def db_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "preset_library.sqlite3"


def _db() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30)
    con.execute("CREATE TABLE IF NOT EXISTS presets (path TEXT PRIMARY KEY, root TEXT, size INTEGER, mtime_ns INTEGER, "
                "data TEXT)")
    return con


def index(root: Path, *, max_files: int = 200000) -> dict[str, Any]:
    known = _known_plugins()
    seen = updated = 0
    with _lock, _db() as con:
        prefix = str(root).rstrip("/\\") + os.sep
        cached = {r[0]: (r[1], r[2]) for r in con.execute("SELECT path, size, mtime_ns FROM presets WHERE path LIKE ?",
                                                          (prefix + "%",))}
        present = set()
        for dirpath, dirs, filenames in os.walk(root):
            dirs[:] = [d for d in dirs if not d.startswith((".", "@", "#"))]
            for name in filenames:
                ext = Path(name).suffix.lower()
                if ext not in PRESET_EXTS or name.startswith("._") or seen >= max_files:
                    continue
                item = Path(dirpath) / name
                seen += 1
                present.add(str(item))
                st = item.stat()
                if cached.get(str(item)) == (st.st_size, st.st_mtime_ns):
                    continue
                con.execute("INSERT OR REPLACE INTO presets VALUES (?,?,?,?,?)",
                            (str(item), str(root), st.st_size, st.st_mtime_ns, json.dumps(describe(item, root, known))))
                updated += 1
        gone = [p for p in cached if p not in present]
        con.executemany("DELETE FROM presets WHERE path=?", [(p,) for p in gone])
    return {"presets": seen, "updated": updated, "removed": len(gone), "indexed_at": time.time()}


def browse(root: Path, *, plugin: str = "", text: str = "", fmt: str = "", limit: int = 500,
           offset: int = 0) -> dict[str, Any]:
    with _lock, _db() as con:
        rows = [json.loads(r[0]) for r in con.execute("SELECT data FROM presets WHERE path LIKE ? ORDER BY path",
                                                      (str(root).rstrip("/\\") + os.sep + "%",))]
    plugins: dict[str, dict[str, Any]] = {}
    for row in rows:
        entry = plugins.setdefault(row["plugin"], {"plugin": row["plugin"], "presets": 0, "formats": set(),
                                                   "vendor": row.get("vendor", "")})
        entry["presets"] += 1
        entry["formats"].add(row["format"])
    words = [w.lower() for w in text.split()]
    hits = [r for r in rows if (not plugin or r["plugin"] == plugin) and (not fmt or r["format"] == fmt)
            and all(w in json.dumps(r).lower() for w in words)]
    summary = sorted(({**v, "formats": sorted(v["formats"])} for v in plugins.values()), key=lambda v: -v["presets"])
    return {"plugins": summary, "total": len(hits), "rows": hits[offset:offset + limit], "indexed": len(rows)}
