"""Extensions — add vendor rules, notifiers and exporters without a release.

Extensions are plain Python files in ``<AUDIOTHECA_HOME>/extensions/`` (the
workspace root in a source checkout). They run with Audiotheca's own
permissions, so loading is **off** unless ``AUDIOTHECA_EXTENSIONS=1`` is set,
and the API can list and run them but never writes extension files.

An extension module may define any of:

    NAME = "My studio rules"                     # display name
    VENDOR_RULES = {"Acme Audio": ["acme", "acmesynth"]}
                                                 # merged into vendor routing (strong priority)
    def notify(title: str, body: str) -> None    # called after built-in notification targets
    def export_run(stamp: str, items: list[dict]) -> tuple[str, str]
                                                 # returns (filename, text) for a run export
    def embed_audio(path: str) -> list[float]    # audio embedding for the sample similarity finder
    def embed_text(text: str) -> list[float]     # text embedding in the same space, for search by description
    def classify_audio(path: str) -> list[tuple[str, float]]
                                                 # sound types for suggested Library tags
    def separate_stems(path: str, out_dir: str, stems: list[str]) -> list[str]
                                                 # stem separation for the Library (ahead of Demucs)
    def generate_audio(prompt: str, kind: str, seconds: float, out_path: str) -> str
                                                 # music or sound effects from a description, for the Studio
    def convert_voice(path: str, voice: str, out_path: str) -> str
                                                 # re-voice a recording, for the Studio
    def on_event(name: str, data: dict) -> None  # every event (see audiotheca.events)

The catalog (Automation > Extensions) installs extensions that ship with
Audiotheca, or ones listed in catalogs an admin adds. Installing writes a file
into the extensions folder, so it needs ``AUDIOTHECA_EXTENSIONS=1``; files from
a catalog on the internet also need ``AUDIOTHECA_EXTENSIONS_INSTALL=1`` and
must match the SHA-256 the catalog lists. Each extension can be switched off
without removing it.

See ``docs/EXTENSIONS.md`` for a worked example.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType
from typing import Any

from api.paths import report_dir, workspace_root

_NAME_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_\-]{0,63}\.py$")
_loaded: dict[str, Any] = {"key": None, "modules": [], "errors": []}


@dataclass
class ExtensionVendor:
    company: str
    keywords: list[str] = field(default_factory=list)
    category: str = "Extension"


def enabled() -> bool:
    return os.environ.get("AUDIOTHECA_EXTENSIONS", "").strip().lower() in {"1", "true", "yes", "on"}


def extensions_dir() -> Path:
    return Path(os.environ.get("AUDIOTHECA_EXTENSIONS_DIR") or (workspace_root() / "extensions"))


def _signature(folder: Path) -> tuple:
    try:
        return tuple(sorted((p.name, p.stat().st_mtime_ns) for p in folder.glob("*.py")))
    except OSError:
        return ()


def load() -> tuple[list[ModuleType], list[dict[str, str]]]:
    if not enabled():
        return [], []
    folder = extensions_dir()
    key = (str(folder), _signature(folder), tuple(sorted(_state()["disabled"])))
    if _loaded["key"] == key:
        return _loaded["modules"], _loaded["errors"]
    modules: list[ModuleType] = []
    errors: list[dict[str, str]] = []
    off = set(_state()["disabled"])
    if folder.is_dir():
        for path in sorted(folder.glob("*.py")):
            if path.name in off:
                continue
            if not _NAME_RE.match(path.name) or path.is_symlink():
                errors.append({"file": path.name, "error": "Skipped: invalid name or symlink"})
                continue
            try:
                spec = importlib.util.spec_from_file_location(f"audiotheca_ext_{path.stem}", path)
                if spec is None or spec.loader is None:
                    raise ImportError("cannot load")
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                modules.append(module)
            except Exception as exc:  # noqa: BLE001 - a broken extension must not break scans
                errors.append({"file": path.name, "error": f"{type(exc).__name__}: {exc}"[:300]})
    _loaded.update({"key": key, "modules": modules, "errors": errors})
    return modules, errors


def describe() -> dict[str, Any]:
    modules, errors = load()
    state = _state()
    rows = []
    for module in modules:
        rules = getattr(module, "VENDOR_RULES", None)
        file = Path(getattr(module, "__file__", "")).name
        rows.append({
            "file": file,
            "name": str(getattr(module, "NAME", "") or Path(getattr(module, "__file__", "")).stem),
            "vendor_rules": len(rules) if isinstance(rules, dict) else 0,
            "notifier": callable(getattr(module, "notify", None)),
            "exporter": callable(getattr(module, "export_run", None)),
            "embedder": callable(getattr(module, "embed_audio", None)),
            "generator": callable(getattr(module, "generate_audio", None)),
            "voice": callable(getattr(module, "convert_voice", None)),
            "events": callable(getattr(module, "on_event", None)),
            "hooks": [h for h in HOOKS if callable(getattr(module, h, None))] + (["VENDOR_RULES"] if isinstance(rules, dict) else []),
            "disabled": False,
            "installed": state["installed"].get(file),
        })
    for file in sorted(state["disabled"]):
        if (extensions_dir() / file).is_file():
            rows.append({"file": file, "name": Path(file).stem, "vendor_rules": 0, "notifier": False, "exporter": False,
                         "embedder": False, "events": False, "hooks": [], "disabled": True,
                         "installed": state["installed"].get(file)})
    return {
        "enabled": enabled(),
        "install_from_internet": internet_install_allowed(),
        "folder": str(extensions_dir()),
        "extensions": rows,
        "errors": errors,
        "catalogs": state["catalogs"],
    }


def vendor_rows() -> list[ExtensionVendor]:
    rows: list[ExtensionVendor] = []
    for module in load()[0]:
        rules = getattr(module, "VENDOR_RULES", None)
        if not isinstance(rules, dict):
            continue
        for company, keywords in rules.items():
            if isinstance(company, str) and isinstance(keywords, (list, tuple)):
                rows.append(ExtensionVendor(company=company.strip(),
                                            keywords=[str(k).strip() for k in keywords if str(k).strip()]))
    return rows


def run_notifiers(title: str, body: str) -> list[dict[str, Any]]:
    results = []
    for module in load()[0]:
        hook = getattr(module, "notify", None)
        if not callable(hook):
            continue
        name = Path(getattr(module, "__file__", "")).name
        try:
            hook(title, body)
            results.append({"id": f"ext:{name}", "name": name, "ok": True})
        except Exception as exc:  # noqa: BLE001
            results.append({"id": f"ext:{name}", "name": name, "ok": False, "error": str(exc)[:200]})
    return results


def exporters() -> dict[str, ModuleType]:
    return {Path(getattr(m, "__file__", "")).stem: m for m in load()[0] if callable(getattr(m, "export_run", None))}


def run_export(name: str, stamp: str) -> tuple[str, str]:
    from audiotheca.run_items import load_items

    module = exporters().get(name)
    if module is None:
        raise KeyError(name)
    filename, text = module.export_run(stamp, load_items(stamp))
    safe = re.sub(r"[^A-Za-z0-9_.\-]", "_", str(filename))[:120] or f"{name}_{stamp}.txt"
    return safe, str(text)


# --------------------------------------------------------------------------- catalog

HOOKS = ("notify", "export_run", "embed_audio", "embed_text", "classify_audio", "separate_stems", "generate_audio", "convert_voice", "on_event")
BUILTIN_DIR = Path(__file__).with_name("extension_catalog")
_ID_RE = re.compile(r"^[a-z0-9_][a-z0-9_\-]{0,62}$")


def internet_install_allowed() -> bool:
    return os.environ.get("AUDIOTHECA_EXTENSIONS_INSTALL", "").strip().lower() in {"1", "true", "yes", "on"}


def _state_path() -> Path:
    return report_dir() / "extensions.json"


def _state() -> dict[str, Any]:
    try:
        data = json.loads(_state_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    return {
        "disabled": [str(x) for x in data.get("disabled", []) if isinstance(x, str)],
        "installed": {str(k): v for k, v in (data.get("installed") or {}).items() if isinstance(v, dict)},
        "catalogs": [str(x) for x in data.get("catalogs", []) if isinstance(x, str)],
    }


def _save_state(state: dict[str, Any]) -> None:
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    tmp.replace(path)
    _loaded["key"] = None


def set_disabled(file: str, disabled: bool) -> None:
    if not _NAME_RE.match(file):
        raise ValueError("Not an extension file name")
    state = _state()
    names = set(state["disabled"])
    if disabled:
        names.add(file)
    else:
        names.discard(file)
    state["disabled"] = sorted(names)
    _save_state(state)


def _clean_entry(raw: dict[str, Any], source: str) -> dict[str, Any] | None:
    ext_id = str(raw.get("id") or "")
    if not _ID_RE.match(ext_id):
        return None
    entry = {
        "id": ext_id,
        "name": str(raw.get("name") or ext_id)[:80],
        "version": str(raw.get("version") or "0")[:20],
        "description": str(raw.get("description") or "")[:500],
        "hooks": [h for h in raw.get("hooks") or [] if h in HOOKS or h == "VENDOR_RULES"],
        "network": [str(h)[:100] for h in raw.get("network") or []][:10],
        "author": str(raw.get("author") or "")[:80],
        "homepage": str(raw.get("homepage") or "") if str(raw.get("homepage") or "").startswith("https://") else "",
        "source": source,
    }
    if source == "builtin":
        path = BUILTIN_DIR / str(raw.get("file") or "")
        if path.parent != BUILTIN_DIR or not path.is_file():
            return None
        entry["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
    else:
        url = str(raw.get("url") or "")
        sha = str(raw.get("sha256") or "").lower()
        if not url.startswith("https://") or not re.fullmatch(r"[0-9a-f]{64}", sha):
            return None
        entry["url"] = url
        entry["sha256"] = sha
    return entry


def builtin_catalog() -> list[dict[str, Any]]:
    try:
        data = json.loads((BUILTIN_DIR / "catalog.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [e for e in (_clean_entry(raw, "builtin") for raw in data.get("extensions", [])) if e]


def _fetch(url: str, limit: int) -> bytes:
    from urllib.request import Request

    from api import security

    with security.open_outbound_url(Request(url, headers={"User-Agent": "Audiotheca-Extensions/1.0"}), timeout=15) as resp:
        data = resp.read(limit + 1)
    if len(data) > limit:
        raise ValueError("The download is too large.")
    return data


def remote_catalog(url: str) -> list[dict[str, Any]]:
    data = json.loads(_fetch(url, 1024 * 1024).decode("utf-8"))
    rows = data.get("extensions", []) if isinstance(data, dict) else []
    return [e for e in (_clean_entry(raw, url) for raw in rows if isinstance(raw, dict)) if e]


def catalog() -> dict[str, Any]:
    """Every catalog entry, marked installed / update available."""
    state = _state()
    entries = builtin_catalog()
    errors = []
    for url in state["catalogs"]:
        try:
            entries += remote_catalog(url)
        except Exception as exc:  # noqa: BLE001
            errors.append({"catalog": url, "error": str(getattr(exc, "detail", exc))[:200]})
    for entry in entries:
        file = entry["id"] + ".py"
        installed = state["installed"].get(file)
        path = extensions_dir() / file
        entry["installed"] = bool(installed and path.is_file())
        entry["installed_version"] = installed.get("version") if installed else None
        entry["update"] = bool(entry["installed"] and installed and installed.get("sha256") != entry["sha256"])
        entry["modified"] = bool(entry["installed"] and installed
                                 and hashlib.sha256(path.read_bytes()).hexdigest() != installed.get("sha256"))
        entry["taken"] = path.is_file() and not entry["installed"]
    return {"entries": entries, "errors": errors, "catalogs": state["catalogs"]}


def add_catalog(url: str) -> list[str]:
    url = url.strip()
    if not url.startswith("https://"):
        raise ValueError("Catalog addresses must start with https://")
    remote_catalog(url)  # must load before it is saved
    state = _state()
    if url not in state["catalogs"]:
        state["catalogs"] = (state["catalogs"] + [url])[:10]
        _save_state(state)
    return state["catalogs"]


def remove_catalog(url: str) -> list[str]:
    state = _state()
    state["catalogs"] = [u for u in state["catalogs"] if u != url]
    _save_state(state)
    return state["catalogs"]


def install(ext_id: str, source: str = "builtin") -> dict[str, Any]:
    if not enabled():
        raise PermissionError("Extensions are off. Start Audiotheca with AUDIOTHECA_EXTENSIONS=1 first.")
    if source != "builtin":
        if source not in _state()["catalogs"]:
            raise ValueError("That catalog is not in the list.")
        if not internet_install_allowed():
            raise PermissionError("Installing from an online catalog needs AUDIOTHECA_EXTENSIONS_INSTALL=1.")
    entries = {e["id"]: e for e in (builtin_catalog() if source == "builtin" else remote_catalog(source))}
    entry = entries.get(ext_id)
    if entry is None:
        raise KeyError(ext_id)
    if source == "builtin":
        raw = next(r for r in json.loads((BUILTIN_DIR / "catalog.json").read_text(encoding="utf-8"))["extensions"] if r.get("id") == ext_id)
        data = (BUILTIN_DIR / raw["file"]).read_bytes()
    else:
        data = _fetch(entry["url"], 2 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise ValueError("The download does not match the catalog's SHA-256, so it was not installed.")
    folder = extensions_dir()
    folder.mkdir(parents=True, exist_ok=True)
    file = ext_id + ".py"
    state = _state()
    target = folder / file
    if target.exists() and file not in state["installed"]:
        raise FileExistsError(f"{file} already exists in the extensions folder and was not installed from a catalog.")
    tmp = folder / (file + ".part")
    tmp.write_bytes(data)
    tmp.replace(target)
    state["installed"][file] = {"id": ext_id, "version": entry["version"], "sha256": entry["sha256"], "source": source}
    _save_state(state)
    return {"file": file, **state["installed"][file]}


def uninstall(file: str) -> None:
    if not _NAME_RE.match(file):
        raise ValueError("Not an extension file name")
    state = _state()
    if file not in state["installed"]:
        raise PermissionError("Only extensions installed from a catalog can be removed here. Delete other files yourself.")
    (extensions_dir() / file).unlink(missing_ok=True)
    state["installed"].pop(file, None)
    state["disabled"] = [d for d in state["disabled"] if d != file]
    _save_state(state)
