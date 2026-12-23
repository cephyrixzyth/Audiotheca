"""DAW-SIDE: DAW helper plugin manifest and JUCE project scaffold."""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path
from typing import Any

PLUGIN_VERSION = "0.2.0"
REPO_TEMPLATE = Path(__file__).resolve().parents[1] / "plugins" / "daw_side" / "template"


def plugin_manifest(
    *,
    formats: tuple[str, ...] = ("vst3", "au"),
    api_base: str | None = None,
) -> dict[str, Any]:
    base = (api_base or os.environ.get("AUDIOTHECA_API_BASE") or "http://127.0.0.1:8787").rstrip("/")
    if not base.endswith("/api"):
        # Accept host-only or full /api base from desktop discovery.
        if "://" in base and not base.rstrip("/").endswith("/api"):
            base = f"{base.rstrip('/')}"
    return {
        "name": "AudiothecaSidecar",
        "vendor": "Audiotheca",
        "version": PLUGIN_VERSION,
        "formats": list(formats),
        "built": False,
        "features": ["library_search", "drag_from_library", "preview", "tempo_sort"],
        "api_base": base if base.endswith("/api") else f"{base}/api",
        "juce_minimum": "7.0.9",
    }


def _write_file(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def write_blueprint(
    *,
    home: str | Path | None = None,
    api_base: str | None = None,
) -> dict[str, Any]:
    root = Path(home or os.environ.get("AUDIOTHECA_HOME", Path.home() / ".audiotheca"))
    plugin_dir = root / "plugins" / "daw_side"
    plugin_dir.mkdir(parents=True, exist_ok=True)

    manifest = plugin_manifest(api_base=api_base)
    manifest_path = plugin_dir / "plugin_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # Copy template tree when present; otherwise emit inline scaffold.
    if REPO_TEMPLATE.is_dir():
        for src in REPO_TEMPLATE.rglob("*"):
            if src.is_file():
                rel = src.relative_to(REPO_TEMPLATE)
                dest = plugin_dir / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dest)
    else:
        _emit_inline_scaffold(plugin_dir)

    build_script = plugin_dir / ("build.ps1" if os.name == "nt" else "build.sh")
    if not build_script.is_file():
        _write_file(
            build_script,
            _build_script_content(plugin_dir),
        )
        if os.name != "nt":
            build_script.chmod(0o755)

    return {
        "manifest_path": str(manifest_path),
        "plugin_dir": str(plugin_dir),
        "cmake": str(plugin_dir / "CMakeLists.txt"),
        "build_script": str(build_script),
        "built": False,
        "ok": True,
        "install_instructions": _install_instructions(plugin_dir),
    }


def _emit_inline_scaffold(plugin_dir: Path) -> None:
    """Write the plugin sources from the copy embedded in the package (no plugins/ folder)."""
    from audiotheca.daw_side_template import TEMPLATE_FILES

    for rel, content in TEMPLATE_FILES.items():
        _write_file(plugin_dir / rel, content)


def _build_script_content(plugin_dir: Path) -> str:
    if os.name == "nt":
        return f"""# AudiothecaSidecar VST3/AU build (Windows)
$ErrorActionPreference = "Stop"
$Root = "{plugin_dir.as_posix()}"
Set-Location $Root
if (-not (Test-Path build)) {{ New-Item -ItemType Directory -Path build | Out-Null }}
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
Write-Host "Artifacts under build/AudiothecaSidecar_artefacts/"
"""
    return f"""#!/usr/bin/env bash
set -euo pipefail
cd "{plugin_dir.as_posix()}"
mkdir -p build
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
echo "Artifacts under build/AudiothecaSidecar_artefacts/"
"""


def _install_instructions(plugin_dir: Path) -> list[str]:
    return [
        "Prerequisites: CMake 3.22+, C++17 compiler, JUCE 7.0.9 (set JUCE_PATH or auto-fetch).",
        f"1. Blueprint exported to: {plugin_dir}",
        f"2. Run build script: {plugin_dir / ('build.ps1' if os.name == 'nt' else 'build.sh')}",
        "   Repo template (no export): scripts/build_daw_sidecar.ps1 (Windows) or scripts/build_daw_sidecar.sh",
        "3. Copy VST3 from build/AudiothecaSidecar_artefacts/VST3/ to your DAW plugin folder.",
        "   Windows: %COMMONPROGRAMFILES%/VST3/  ·  macOS: ~/Library/Audio/Plug-Ins/VST3/  ·  Linux: ~/.vst3/",
        "4. Rescan plugins in your DAW and add Audiotheca Sidecar to any track (it passes audio through).",
        "5. Press Connect (Audiotheca on this computer), or paste the API token for a remote server.",
        "6. For a NAS or Docker library, map the server's library path to where it is mounted on this computer.",
        "7. Search, double-click to preview on the track, and drag files onto the DAW timeline.",
    ]


BUILD_TIMEOUT_SEC = 45 * 60


def system_vst3_dir() -> Path:
    """The per-machine (Windows) or per-user (macOS, Linux) VST3 folder DAWs scan."""
    if os.name == "nt":
        return Path(os.environ.get("COMMONPROGRAMFILES", r"C:\Program Files\Common Files")) / "VST3"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Audio" / "Plug-Ins" / "VST3"
    return Path.home() / ".vst3"


def install_daw_sidecar(
    *,
    home: str | Path | None = None,
    dry_run: bool = True,
    copy_to_system: bool = True,
    api_base: str | None = None,
    timeout_sec: int = BUILD_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Export blueprint (if needed) and run CMake build for the DAW sidecar plugin."""
    import subprocess

    blueprint = write_blueprint(home=home, api_base=api_base)
    plugin_dir = Path(blueprint["plugin_dir"])
    build_script = Path(blueprint["build_script"])
    log: list[str] = []

    if not shutil.which("cmake"):
        return {
            **blueprint,
            "ok": False,
            "built": False,
            "error": "cmake not found on PATH — install CMake 3.22+",
            "log": log,
        }

    if dry_run:
        log.append(f"Would run: {build_script} (timeout {timeout_sec}s)")
        if copy_to_system:
            log.append("Would copy VST3 (and AU on macOS) to system plugin folders after build")
        return {**blueprint, "ok": True, "built": False, "dry_run": True, "log": log}

    try:
        if os.name == "nt":
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(build_script)],
                cwd=str(plugin_dir),
                capture_output=True,
                text=True,
                check=False,
                timeout=timeout_sec,
            )
        else:
            proc = subprocess.run(
                [str(build_script)],
                cwd=str(plugin_dir),
                capture_output=True,
                text=True,
                check=False,
                timeout=timeout_sec,
            )
        if proc.stdout:
            log.extend(proc.stdout.splitlines())
        if proc.stderr:
            log.extend(proc.stderr.splitlines())
        if proc.returncode != 0:
            return {
                **blueprint,
                "ok": False,
                "built": False,
                "error": f"build failed (exit {proc.returncode})",
                "log": log,
            }
    except subprocess.TimeoutExpired:
        return {
            **blueprint,
            "ok": False,
            "built": False,
            "error": f"build timed out after {timeout_sec}s",
            "log": log,
        }
    except OSError as exc:
        return {**blueprint, "ok": False, "built": False, "error": str(exc), "log": log}

    artefacts = plugin_dir / "build" / "AudiothecaSidecar_artefacts"
    vst3_src = artefacts / "VST3"
    au_src = artefacts / "AU"
    installed_to = ""
    installed_au = ""
    install_errors: list[str] = []

    def install_bundles(bundles: list[Path], dest_root: Path, label: str) -> str:
        """Copy built bundles into a plugin folder. A refused copy is reported, not raised."""
        last = ""
        for bundle in bundles:
            target = dest_root / bundle.name
            try:
                dest_root.mkdir(parents=True, exist_ok=True)
                if target.exists():
                    shutil.rmtree(target)
                shutil.copytree(bundle, target)
            except OSError as exc:
                message = f"Could not install {label} {bundle.name} to {dest_root}: {exc}"
                if isinstance(exc, PermissionError) and os.name == "nt":
                    message += " (run Audiotheca as administrator, or copy the bundle there yourself)"
                install_errors.append(message)
                log.append(message)
                continue
            last = str(target)
            log.append(f"Installed {label} {bundle.name} -> {target}")
        return last

    if copy_to_system and vst3_src.is_dir():
        installed_to = install_bundles(sorted(vst3_src.glob("*.vst3")), system_vst3_dir(), "VST3")

    if copy_to_system and sys.platform == "darwin" and au_src.is_dir():
        au_dest = Path.home() / "Library" / "Audio" / "Plug-Ins" / "Components"
        installed_au = install_bundles(sorted([*au_src.glob("*.component"), *au_src.glob("*.au")]), au_dest, "AU")

    manifest = plugin_manifest(api_base=api_base)
    manifest["built"] = True
    manifest_path = plugin_dir / "plugin_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    return {
        **blueprint,
        "ok": True,
        "built": True,
        "artefacts_dir": str(artefacts),
        "installed_vst3": installed_to,
        "installed_au": installed_au,
        "install_errors": install_errors,
        "log": log,
    }
